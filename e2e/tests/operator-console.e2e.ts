import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { Redis } from 'iovalkey';
import pg from 'pg';
import { expectNoSeriousA11yViolations, magicLinkFor, signIn, totp } from './support.ts';

/**
 * FEAT-070 AC-9, AC-10 (DSH-06, DSH-04 p, AUTH-03 operators; UC-34): the dev operator signs
 * in through the emailed link, enrols an authenticator, finds the second tenant, changes
 * its plan behind a step-up, suspends it (its member sees SCR-APP-059 and its widget key is
 * refused), unsuspends it, and reads the operator audit for it. Axe on every screen at
 * 1440 px and 375 × 5000 (STATE.md). The tenant goes back to active and its plan after.
 */
const CONSOLE = 'http://localhost:5174';
const API = 'http://localhost:3000';
const WIDGET_ORIGIN = 'http://localhost:5175';
const OPERATOR = 'operator@kakiagent.test';
const SECOND = '22222222-2222-4222-8222-222222222222';
const SECOND_NAME = 'Second Tenant Pte Ltd';
const SECOND_OWNER = 'owner@second-tenant.test';

function ownerUrl(): string {
  if (process.env.DATABASE_OWNER_URL) return process.env.DATABASE_OWNER_URL;
  const env = readFileSync(new URL('../../packages/db/.env', import.meta.url), 'utf8');
  const url = /^DATABASE_OWNER_URL=(.+)$/m.exec(env)?.[1];
  if (!url) throw new Error('DATABASE_OWNER_URL is not set (run scripts/gen-local-env.mjs)');
  return url;
}

let owner: pg.Client;
let original: { plan: string; plan_assigned_at: Date | null; plan_assigned_by: string | null };

/** The operator link limits (5 per address, 20 per IP in 15 minutes) would stop reruns. */
async function resetOperatorLinkLimits() {
  const valkey = new Redis(process.env.VALKEY_URL ?? 'redis://localhost:6379', {
    lazyConnect: true,
  });
  await valkey.connect();
  const keys = await valkey.keys('rl:ops:*');
  if (keys.length) await valkey.del(...keys);
  valkey.disconnect();
}

/** Each browser project enrols afresh: forget the operator's authenticator and sessions. */
async function resetOperatorTwoStep() {
  await owner.query(
    `with op as (select id from operators where email = $1)
     update operator_sessions set revoked_at = now()
      where operator_id in (select id from op) and revoked_at is null`,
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

/** Makes the next tenant change ask for a code again (step-up lasts 10 minutes, D4). */
async function ageStepUp() {
  await owner.query(
    `update operator_sessions set step_up_at = now() - interval '11 minutes'
      where operator_id = (select id from operators where email = $1) and revoked_at is null`,
    [OPERATOR],
  );
}

/** A code the server hasn't seen: each accepted code must be a later 30 s step (replay). */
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

async function settled(page: Page) {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
}

/** Axe at 1440 px wide and at 375 × 5000 (the phone-width standard, STATE.md). */
async function axeBothWidths(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await settled(page);
  await expectNoSeriousA11yViolations(page);
  await page.setViewportSize({ width: 375, height: 5000 });
  await settled(page);
  await expectNoSeriousA11yViolations(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function widgetConfigStatus(page: Page) {
  const res = await page.request.get(`${API}/widget/v1/config?key=wk_dev_second`, {
    headers: { origin: WIDGET_ORIGIN },
  });
  return res.status();
}

test.beforeAll(async () => {
  owner = new pg.Client({ connectionString: ownerUrl() });
  await owner.connect();
  const r = await owner.query(
    `select plan, plan_assigned_at, plan_assigned_by from tenants where id = $1`,
    [SECOND],
  );
  original = r.rows[0];
});

test.afterAll(async () => {
  await owner?.end();
});

test.beforeEach(async () => {
  await resetOperatorLinkLimits();
  await resetOperatorTwoStep();
});

test.afterEach(async () => {
  await owner.query(
    `update tenants
        set status = 'active', suspended_at = null, suspended_by = null, suspend_reason = null,
            plan = $2, plan_assigned_at = $3, plan_assigned_by = $4
      where id = $1`,
    [SECOND, original.plan, original.plan_assigned_at, original.plan_assigned_by],
  );
});

test('operator signs in, changes a plan, suspends and unsuspends a tenant', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);

  // SCR-OPS-001: sign-in, the emailed link, authenticator setup, recovery codes.
  await page.goto(`${CONSOLE}/sign-in`);
  await expect(page.getByRole('heading', { name: 'Operator sign-in' })).toBeVisible();
  await axeBothWidths(page);
  const since = new Date(Date.now() - 1000);
  await page.getByLabel('Work email').fill(OPERATOR);
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const link = await magicLinkFor(OPERATOR, since, 'verify');
  await page.goto(link.replace(/^https?:\/\/[^/]+/, CONSOLE));
  await expect(page).toHaveURL(`${CONSOLE}/two-step/setup`);
  await expect(page.getByRole('heading', { name: 'Set up your authenticator' })).toBeVisible();
  const keyText = await page.locator('.setup-key').textContent();
  const secret = (keyText ?? '').replace(/\s/g, '');
  expect(secret.length).toBeGreaterThanOrEqual(16);
  await expect(page.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
  await axeBothWidths(page);
  await page.getByLabel('6-digit code').fill(await freshCode(secret));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem'),
  ).toHaveCount(10);
  const go = page.getByRole('button', { name: 'Continue to tenants' });
  await expect(go).toBeDisabled();
  await page.getByLabel("I've saved these codes").check();
  await go.click();

  // SCR-OPS-002: find the second tenant by search.
  await expect(page).toHaveURL(`${CONSOLE}/tenants`);
  await expect(page.getByRole('heading', { name: 'Tenants', level: 1 })).toBeVisible();
  await page.getByLabel('Search name or slug').fill('second-ten');
  await expect(page).toHaveURL(/q=second-ten/);
  const row = page.getByRole('row', { name: new RegExp(SECOND_NAME) });
  await expect(row).toBeVisible();
  await axeBothWidths(page);
  await row.getByRole('link', { name: SECOND_NAME }).click();

  // SCR-OPS-003: change the plan behind a step-up.
  await expect(page.getByRole('heading', { name: SECOND_NAME, level: 1 })).toBeVisible();
  await axeBothWidths(page);
  await ageStepUp();
  await page.getByRole('button', { name: 'Change plan…' }).click();
  const planDialog = page.getByRole('dialog', { name: `Change plan for ${SECOND_NAME}` });
  await planDialog.getByLabel(/^Pro —/).check();
  const planCode = planDialog.getByLabel('Authenticator code');
  if (!(await planCode.isVisible()))
    await planDialog.getByRole('button', { name: 'Change plan' }).click();
  await expect(planCode).toBeVisible();
  await planCode.fill(await freshCode(secret));
  await planDialog.getByRole('button', { name: 'Change plan' }).click();
  await expect(planDialog).toBeHidden();
  await expect(page.getByRole('status').getByText('Plan changed to Pro.')).toBeVisible();

  // Suspend: the step-up is still fresh.
  await page.getByRole('button', { name: 'Suspend…' }).click();
  const suspendDialog = page.getByRole('dialog', { name: `Suspend ${SECOND_NAME}?` });
  await suspendDialog.getByLabel('Reason').selectOption({ label: 'Security concern' });
  await suspendDialog.getByLabel('Note for operators (optional)').fill('E2E check');
  await suspendDialog.getByRole('button', { name: 'Suspend business' }).click();
  await expect(suspendDialog).toBeHidden();
  await expect(page.getByText(`${SECOND_NAME} is suspended.`)).toBeVisible();
  await expect(
    page.locator('.alert--danger').getByText('Suspended', { exact: true }),
  ).toBeVisible();
  await axeBothWidths(page);

  // The member sees the suspended page; the widget key is refused.
  const member = await browser.newContext();
  const memberPage = await member.newPage();
  await signIn(memberPage, SECOND_OWNER);
  await expect(
    memberPage.getByRole('heading', { name: 'This account is suspended' }),
  ).toBeVisible();
  await expect(memberPage.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await axeBothWidths(memberPage);
  expect(await widgetConfigStatus(memberPage)).not.toBe(200);

  // Unsuspend.
  await page.getByRole('button', { name: 'Unsuspend…' }).click();
  const unsuspendDialog = page.getByRole('dialog', { name: `Unsuspend ${SECOND_NAME}?` });
  await unsuspendDialog.getByRole('button', { name: 'Unsuspend' }).click();
  await expect(unsuspendDialog).toBeHidden();
  await expect(page.getByText(`${SECOND_NAME} is active again.`)).toBeVisible();
  expect(await widgetConfigStatus(memberPage)).toBe(200);
  await memberPage.reload();
  await expect(memberPage.getByRole('heading', { name: 'This account is suspended' })).toBeHidden();
  await member.close();

  // SCR-OPS-008: the operator audit for this tenant.
  await page.getByRole('link', { name: 'Operator audit for this tenant' }).click();
  await expect(page).toHaveURL(new RegExp(`/audit\\?tenant=${SECOND}`));
  await expect(page.getByText(`Tenant: ${SECOND_NAME}`)).toBeVisible();
  const table = page.getByRole('region', { name: 'Operator audit' });
  for (const action of ['Changed plan', 'Suspended tenant', 'Unsuspended tenant', 'Viewed tenant'])
    await expect(table.getByRole('cell', { name: action, exact: true }).first()).toBeVisible();
  await expect(table.getByText('Security concern · “E2E check”')).toBeVisible();
  await axeBothWidths(page);
});
