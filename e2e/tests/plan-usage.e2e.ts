import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { Redis } from 'iovalkey';
import pg from 'pg';
import { expectNoSeriousA11yViolations, magicLinkFor, signIn, totp } from './support.ts';

/**
 * FEAT-067 AC-11 (DSH-04, DSH-07, DSH-08; UC-34 3a, UC-37 4): the second tenant is over the
 * Starter file limit (the spec adds its own files); the operator picks Starter and the preview
 * says what's over; the Owner sees banner 2 and the chooser on Plan and usage (SCR-APP-046),
 * changes the choice, applies it and sees the paused list; Add files shows the upgrade prompt;
 * the operator assigns Growth and the Owner resumes a paused file. Axe at 1440 px and
 * 375 × 5000 on SCR-APP-046 (pending, paused). Everything the spec changed is put back after.
 */
const CONSOLE = 'http://localhost:5174';
const OPERATOR = 'operator@kakiagent.test';
const SECOND = '22222222-2222-4222-8222-222222222222';
const SECOND_NAME = 'Second Tenant Pte Ltd';
const SECOND_OWNER = 'owner@second-tenant.test';
/** The spec's own files: names without digits (run tags must have none). */
const PREFIX = 'Plan sample ';
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const NAMES = Array.from(
  { length: 52 },
  (_, i) => `${PREFIX}${LETTERS[Math.floor(i / 26)]}${LETTERS[i % 26]}.pdf`,
);

function ownerUrl(): string {
  if (process.env.DATABASE_OWNER_URL) return process.env.DATABASE_OWNER_URL;
  const env = readFileSync(new URL('../../packages/db/.env', import.meta.url), 'utf8');
  const url = /^DATABASE_OWNER_URL=(.+)$/m.exec(env)?.[1];
  if (!url) throw new Error('DATABASE_OWNER_URL is not set (run scripts/gen-local-env.mjs)');
  return url;
}

let owner: pg.Client;
let original: { plan: string; plan_assigned_at: Date | null; plan_assigned_by: string | null };

async function resetOperator() {
  const valkey = new Redis(process.env.VALKEY_URL ?? 'redis://localhost:6379', {
    lazyConnect: true,
  });
  await valkey.connect();
  const keys = await valkey.keys('rl:ops:*');
  if (keys.length) await valkey.del(...keys);
  valkey.disconnect();
  await owner.query(
    `update operator_sessions set revoked_at = now()
      where operator_id = (select id from operators where email = $1) and revoked_at is null`,
    [OPERATOR],
  );
  await owner.query(
    `delete from operator_recovery_codes where operator_id = (select id from operators where email = $1)`,
    [OPERATOR],
  );
  await owner.query(
    `update operators
        set totp_secret_ciphertext = null, totp_key_ref = null, totp_confirmed_at = null,
            last_used_step = null, failed_attempts = 0, locked_until = null
      where email = $1`,
    [OPERATOR],
  );
}

/** Makes the next tenant change ask for a code again (step-up lasts 10 minutes). */
async function ageStepUp() {
  await owner.query(
    `update operator_sessions set step_up_at = now() - interval '11 minutes'
      where operator_id = (select id from operators where email = $1) and revoked_at is null`,
    [OPERATOR],
  );
}

/** A code the server hasn't seen: each accepted code must be a later 30 s step. */
let lastStep = 0;
async function freshCode(secret: string) {
  for (;;) {
    const now = Math.floor(Date.now() / 30_000);
    const step = Math.max(now, lastStep + 1);
    if (step <= now + 1) {
      lastStep = step;
      return totp(secret, step);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Signs the operator in, enrols an authenticator and opens the second tenant. */
async function operatorOnSecondTenant(ops: Page): Promise<string> {
  await ops.goto(`${CONSOLE}/sign-in`);
  const since = new Date(Date.now() - 1000);
  await ops.getByLabel('Work email').fill(OPERATOR);
  await ops.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(ops.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const link = await magicLinkFor(OPERATOR, since, 'verify');
  await ops.goto(link.replace(/^https?:\/\/[^/]+/, CONSOLE));
  await expect(ops.getByRole('heading', { name: 'Set up your authenticator' })).toBeVisible();
  const secret = ((await ops.locator('.setup-key').textContent()) ?? '').replace(/\s/g, '');
  await ops.getByLabel('6-digit code').fill(await freshCode(secret));
  await ops.getByRole('button', { name: 'Confirm' }).click();
  await ops.getByLabel("I've saved these codes").check();
  await ops.getByRole('button', { name: 'Continue to tenants' }).click();
  await ops.goto(`${CONSOLE}/tenants/${SECOND}`);
  await expect(ops.getByRole('heading', { name: SECOND_NAME, level: 1 })).toBeVisible();
  return secret;
}

/** Change plan… → pick → (preview check) → step-up code → submit. */
async function changePlan(
  ops: Page,
  secret: string,
  label: RegExp,
  preview: RegExp,
  toast: RegExp,
) {
  await ageStepUp();
  await ops.getByRole('button', { name: 'Change plan…' }).click();
  const dialog = ops.getByRole('dialog', { name: `Change plan for ${SECOND_NAME}` });
  await dialog.getByLabel(label).check();
  await expect(dialog.getByTestId('plan-preview')).toHaveText(preview);
  const code = dialog.getByLabel('Authenticator code');
  if (!(await code.isVisible())) await dialog.getByRole('button', { name: 'Change plan' }).click();
  await expect(code).toBeVisible();
  await code.fill(await freshCode(secret));
  await dialog.getByRole('button', { name: 'Change plan' }).click();
  await expect(dialog).toBeHidden();
  await expect(ops.getByRole('status').getByText(toast)).toBeVisible();
}

async function axeBothWidths(page: Page) {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 375, height: 5000 },
  ]) {
    await page.setViewportSize(size);
    await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function restore() {
  await owner.query(`delete from plan_downgrades where tenant_id = $1`, [SECOND]);
  await owner.query(`update kb_sources set paused_at = null where tenant_id = $1`, [SECOND]);
  await owner.query(`update channel_connections set plan_paused_at = null where tenant_id = $1`, [
    SECOND,
  ]);
  await owner.query(`delete from kb_sources where tenant_id = $1 and name like $2`, [
    SECOND,
    `${PREFIX}%`,
  ]);
  await owner.query(
    `update tenants set plan = $2, plan_assigned_at = $3, plan_assigned_by = $4 where id = $1`,
    [SECOND, original.plan, original.plan_assigned_at, original.plan_assigned_by],
  );
}

test.beforeAll(async () => {
  owner = new pg.Client({ connectionString: ownerUrl() });
  await owner.connect();
  original = (
    await owner.query(
      `select plan, plan_assigned_at, plan_assigned_by from tenants where id = $1`,
      [SECOND],
    )
  ).rows[0];
});

test.afterAll(async () => {
  await owner?.end();
});

test.beforeEach(async () => {
  await restore();
  await resetOperator();
  // Over Starter's 50 files whatever else the tenant holds; oldest first by name.
  await owner.query(
    `insert into kb_sources (tenant_id, kind, name, upload_key, file_size, created_by, status, created_at)
     select $1, 'file', n, 'plan-e2e/' || gen_random_uuid(), 10, 'e2e', 'ready',
            now() - interval '1 day' + make_interval(secs => o)
       from unnest($2::text[]) with ordinality as t(n, o)`,
    [SECOND, NAMES],
  );
});

test.afterEach(async () => {
  await restore();
});

test('an over-limit downgrade: preview, choose, apply, prompt, resume', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const opsContext = await browser.newContext();
  const ops = await opsContext.newPage();

  // SCR-OPS-003: Starter is over the file limit, so it waits 7 days for the Owner's choice.
  const secret = await operatorOnSecondTenant(ops);
  await changePlan(
    ops,
    secret,
    /^Starter —/,
    /Over the Starter limits: .*files \d[\d,]* of 50\. The change takes effect on \d{1,2} \w{3} \d{4}; the Owner chooses what pauses\./,
    /^Plan change to Starter scheduled for \d{1,2} \w{3} \d{4}\.$/,
  );
  await expect(ops.getByTestId('pending-to')).toContainText('Starter');

  // Banner 2 on every page but Plan and usage; Choose opens SCR-APP-046.
  await signIn(page, SECOND_OWNER);
  const banner = page.getByTestId('plan-banner');
  await expect(banner).toContainText(/Your plan changes to Starter on .+\. Choose what stays on\./);
  await banner.getByRole('link', { name: 'Choose' }).click();
  await expect(page).toHaveURL(/\/settings\/plan$/);
  await expect(page.getByRole('heading', { name: 'Plan and usage', level: 1 })).toBeVisible();
  const totals = page.getByTestId('keep-totals');
  await expect(totals).toHaveText(/^Keeping \d[\d,]* of 100 pages · 50 of 50 files · /);
  await axeBothWidths(page);

  // The default keeps the oldest 50 files: the newest of the spec's is unticked.
  const newest = page.getByRole('checkbox', { name: NAMES[51]!, exact: true });
  const oldest = page.getByRole('checkbox', { name: NAMES[0]!, exact: true });
  await expect(newest).not.toBeChecked();
  await expect(oldest).toBeChecked();
  await newest.check();
  await expect(totals).toHaveText('Too many kept: files 51 of 50.');
  await expect(page.getByRole('button', { name: 'Save choice' })).toBeDisabled();
  await oldest.uncheck();
  await expect(totals).toHaveText(/· 50 of 50 files ·/);
  await page.getByRole('button', { name: 'Save choice' }).click();
  await expect(page.getByRole('status').getByText(/^Choice saved\. It applies on /)).toBeVisible();
  await expect(page.getByText(/^Saved by .+ on \d{1,2} \w{3} \d{4}\.$/)).toBeVisible();

  // Apply now: the oldest file pauses; nothing is deleted.
  await page.getByRole('button', { name: 'Apply now…' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Change to Starter now?' });
  await expect(confirm).toContainText('Nothing is deleted.');
  await confirm.getByRole('button', { name: 'Apply now' }).click();
  await expect(page.getByRole('status').getByText("You're now on Starter.")).toBeVisible();
  const paused = page.getByTestId('paused-list');
  await expect(paused.getByText(NAMES[0]!, { exact: true })).toBeVisible();
  await expect(page.getByTestId('plan-tier')).toContainText('Starter');
  await axeBothWidths(page);

  // Add files at the limit: the prompt, and Choose files is disabled.
  await page.goto('/knowledge/sources/new#files');
  await expect(page.getByTestId('plan-limit').first()).toContainText(
    "Your Starter plan includes 50 files, and you've used them all.",
  );
  await expect(page.getByRole('button', { name: 'Choose files' })).toBeDisabled();
  // Sources shows the paused chip on the paused file's row.
  await page.goto('/knowledge/sources');
  await expect(
    page.getByRole('listitem').filter({ hasText: NAMES[0]! }).getByTestId('paused-chip'),
  ).toBeVisible();

  // The operator assigns Growth (fits, so at once); the Owner resumes the paused file.
  await changePlan(ops, secret, /^Growth —/, /^Takes effect now\.$/, /^Plan changed to Growth\.$/);
  await page.goto('/settings/plan');
  await page.getByRole('button', { name: `Resume ${NAMES[0]}` }).click();
  await expect(page.getByRole('status').getByText(`${NAMES[0]} resumed.`)).toBeVisible();
  // Other paused rows (the tenant's newer sources) may stay; this one has gone.
  await expect(page.getByTestId('paused-list').getByText(NAMES[0]!, { exact: true })).toHaveCount(
    0,
  );
  await opsContext.close();
});
