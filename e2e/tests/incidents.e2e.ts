import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { Redis } from 'iovalkey';
import pg from 'pg';
import {
  emailWithSubject,
  expectNoSeriousA11yViolations,
  magicLinkFor,
  signIn,
  totp,
} from './support.ts';

/**
 * FEAT-072 AC-11, AC-12, AC-13 (GOV-10, UC-38; SCR-OPS-007): the dev operator records an
 * incident, starts the assessment, fills it in, adds the bakery, marks it affected with a
 * count, and sends the notice through step-up (focus starts on Cancel). The scheduler emails
 * it to the bakery Owner (Mailpit, plain text) and the notices log shows it sent with its
 * time and recipients. The operator closes the incident as a breach, and the bakery Owner
 * finds the audit log entry with the ref. Axe at 1440 px and 375 × 5000 on both pages
 * (STATE.md). Each browser project records its own incident.
 */

const CONSOLE = 'http://localhost:5174';
const DASHBOARD = 'http://localhost:5173';
const OPERATOR = 'operator@kakiagent.test';
const BAKERY_NAME = 'Kaki Bakery';
const BAKERY_OWNER = 'owner@kaki-bakery.test';

function ownerUrl(): string {
  if (process.env.DATABASE_OWNER_URL) return process.env.DATABASE_OWNER_URL;
  const env = readFileSync(new URL('../../packages/db/.env', import.meta.url), 'utf8');
  const url = /^DATABASE_OWNER_URL=(.+)$/m.exec(env)?.[1];
  if (!url) throw new Error('DATABASE_OWNER_URL is not set (run scripts/gen-local-env.mjs)');
  return url;
}

let owner: pg.Client;

async function valkeyDel(pattern: string) {
  const valkey = new Redis(process.env.VALKEY_URL ?? 'redis://localhost:6379', {
    lazyConnect: true,
  });
  await valkey.connect();
  const keys = await valkey.keys(pattern);
  if (keys.length) await valkey.del(...keys);
  valkey.disconnect();
}

/** Each run enrols afresh: forget the operator's authenticator and sessions. */
async function resetOperatorTwoStep() {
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

/** Makes the notice ask for a code (step-up lasts 10 minutes, D4). */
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
  await expect(page.locator('main[aria-busy="true"]')).toHaveCount(0);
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

/** Signs the dev operator in and enrols an authenticator; returns its secret. */
async function operatorSignIn(page: Page) {
  await page.goto(`${CONSOLE}/sign-in`);
  const since = new Date(Date.now() - 1000);
  await page.getByLabel('Work email').fill(OPERATOR);
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const link = await magicLinkFor(OPERATOR, since, 'verify');
  await page.goto(link.replace(/^https?:\/\/[^/]+/, CONSOLE));
  await expect(page).toHaveURL(`${CONSOLE}/two-step/setup`);
  const keyText = await page.locator('.setup-key').textContent();
  const secret = (keyText ?? '').replace(/\s/g, '');
  await page.getByLabel('6-digit code').fill(await freshCode(secret));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByLabel("I've saved these codes").check();
  await page.getByRole('button', { name: 'Continue to tenants' }).click();
  await expect(page).toHaveURL(`${CONSOLE}/tenants`);
  return secret;
}

test.beforeAll(async () => {
  owner = new pg.Client({ connectionString: ownerUrl() });
  await owner.connect();
});

test.beforeEach(async () => {
  await valkeyDel('rl:ops:*');
  await resetOperatorTwoStep();
});

test.afterAll(async () => {
  await owner?.end();
});

test('the operator records an incident and notifies the bakery, who sees it in the audit log (AC-11, AC-12, AC-13)', async ({
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  const consoleContext = await browser.newContext();
  const page = await consoleContext.newPage();
  const secret = await operatorSignIn(page);
  const title = `Export check ${testInfo.project.name}`;

  // SCR-OPS-007 list: the nav entry, then Record incident.
  await page.getByRole('link', { name: /^Incidents/ }).click();
  await expect(page.getByRole('heading', { name: 'Incidents', level: 1 })).toBeVisible();
  await axeBothWidths(page);
  await page.getByRole('button', { name: 'Record incident' }).click();
  const record = page.getByRole('dialog', { name: 'Record incident' });
  await record.getByLabel('Title').fill(title);
  await record.getByLabel('How it was found').selectOption('staff');
  await record
    .getByLabel('What happened')
    .fill('An unexpected export of conversations ran from an unknown address.');
  await record.getByRole('button', { name: 'Record incident' }).click();

  // Detail: focus on the new incident's title.
  const heading = page.getByRole('heading', { name: title, level: 1 });
  await expect(heading).toBeFocused();
  const ref = (await page.locator('.breadcrumb [aria-current="page"]').textContent())?.trim();
  expect(ref).toMatch(/^INC-\d{4}-\d{3,}$/);
  const main = page.locator('main');
  await expect(main.locator('.tenant-head').getByText('Suspected')).toBeVisible();

  await page.getByRole('button', { name: 'Start assessment' }).click();
  await expect(main.locator('.tenant-head').getByText('Assessing')).toBeVisible();

  await page.getByRole('button', { name: 'Edit assessment' }).click();
  await page.getByLabel('Cause', { exact: true }).fill('A staff API key was exposed.');
  await page.getByLabel('Likely impact').fill('Names and phone numbers may have been seen.');
  await page.getByLabel('Conversation content').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Edit assessment' })).toBeFocused();
  await expect(page.getByText('A staff API key was exposed.')).toBeVisible();

  // Add the bakery and mark it affected with a count (the incident becomes confirmed).
  await page.getByRole('button', { name: 'Add businesses' }).click();
  const add = page.getByRole('dialog', { name: 'Add businesses' });
  await add.getByLabel('Search businesses').fill(BAKERY_NAME);
  await add.getByRole('button', { name: 'Search' }).click();
  await add.getByLabel(BAKERY_NAME, { exact: true }).check();
  await add.getByRole('button', { name: 'Add 1' }).click();
  await expect(add).toBeHidden();
  await page.getByRole('button', { name: `Mark affected ${BAKERY_NAME}` }).click();
  const assess = page.getByRole('dialog', { name: `Mark ${BAKERY_NAME} affected` });
  await assess.getByLabel(/^People affected/).fill('120');
  await assess.getByRole('button', { name: 'Mark affected' }).click();
  await expect(assess).toBeHidden();
  await expect(main.locator('.tenant-head').getByText('Confirmed')).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(BAKERY_NAME) })).toContainText('about 120');
  await expect(page.getByTestId('due-banner')).toContainText(`Notify ${BAKERY_NAME} by`);

  // The notice: exact text, focus on Cancel, step-up, then queued.
  await ageStepUp();
  const since = new Date(Date.now() - 1000);
  await page.getByRole('button', { name: `Notify ${BAKERY_NAME}` }).click();
  const notice = page.getByRole('dialog', { name: `Send security notice to ${BAKERY_NAME}` });
  await expect(notice.getByTestId('notice-text')).toContainText(ref!);
  await expect(notice.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(notice.getByText(/^Goes to \d+ (person|people)/)).toBeVisible();
  const code = notice.getByLabel('Authenticator code');
  if (!(await code.isVisible())) await notice.getByRole('button', { name: 'Send notice' }).click();
  await expect(code).toBeVisible();
  await code.fill(await freshCode(secret));
  await notice.getByRole('button', { name: 'Send notice' }).click();
  await expect(notice).toBeHidden();
  await expect(
    page.getByRole('status').getByText(`Notice queued for ${BAKERY_NAME}`),
  ).toBeVisible();

  // The scheduler sends within a minute (INCIDENT_SWEEP_MS 60 s): wait up to 90 s, then shown as sent.
  const text = await emailWithSubject(
    BAKERY_OWNER,
    since,
    `Security incident notice ${ref}: your business data was affected`,
    180,
  );
  expect(text).toContain(ref!);
  await expect(page.getByTestId('notice-sent').first()).toHaveText(/\d{4}, \d{1,2}:\d{2} [ap]m/, {
    timeout: 90_000,
  });
  await expect(page.getByRole('table', { name: 'Notices sent to businesses' })).toContainText(
    /\d+ (person|people)/,
  );
  await expect(page.getByTestId('due-banner')).toHaveCount(0);
  await axeBothWidths(page);

  // Close as a breach.
  await page.getByRole('button', { name: 'Close incident' }).click();
  const close = page.getByRole('dialog', { name: 'Close incident' });
  await close.getByLabel('Breach', { exact: true }).check();
  await close.getByLabel('Closing note').fill('Key rotated; the bakery was notified.');
  await close.getByRole('button', { name: 'Close incident' }).click();
  await expect(close).toBeHidden();
  await expect(main.locator('.tenant-head').getByText('Closed: breach')).toBeVisible();
  await expect(page.getByText(/^Closed as breach on /)).toBeVisible();
  await consoleContext.close();

  // The bakery Owner's audit log names the notice and its ref.
  const ownerContext = await browser.newContext({ baseURL: DASHBOARD });
  const tab = await ownerContext.newPage();
  await signIn(tab, BAKERY_OWNER);
  await tab.goto('/settings/audit');
  await expect(
    tab
      .getByTestId('audit-row')
      .filter({ hasText: `Security incident notice sent to the Owner and Admins (${ref})` }),
  ).toHaveCount(1);
  await ownerContext.close();
});
