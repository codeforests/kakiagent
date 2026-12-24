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
 * FEAT-073 AC-9, AC-10 (AUTH-08, GOV-07; SCR-OPS-009, SCR-APP-047): the dev operator publishes
 * a scheduled material Terms of Service version (a label unique to the run, effective on the
 * earliest date) through step-up. The bakery Owner gets the notice email (Mailpit), sees the
 * banner, reads `/legal/tos?version=…`, accepts on Privacy and data, and the banner goes. The
 * console version page shows the bakery accepted, and the operator withdraws the version, so
 * shared dev tenants never reach the gate (D9). Axe at 1440 px and 375 × 5000 on the console
 * pages and Privacy (STATE.md).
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

/** Makes the next write ask for a code (step-up lasts 10 minutes, FEAT-070 D4). */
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

/** Letters only (E2E run tags have no digits): unique per run and browser. */
const runTag = () =>
  Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join(
    '',
  );

/** A scheduled ToS version left by an earlier failed run would block publishing: withdraw it. */
async function withdrawLeftover(page: Page, secret: string) {
  const withdraw = page.getByRole('button', {
    name: 'Withdraw scheduled version of Terms of Service',
  });
  if (!(await withdraw.isVisible())) return;
  await withdraw.click();
  const dialog = page.getByRole('dialog', { name: /^Withdraw Terms of Service version / });
  await stepUpAndSubmit(dialog, secret, 'Withdraw version');
  await expect(dialog).toBeHidden();
}

async function stepUpAndSubmit(
  dialog: ReturnType<Page['getByRole']>,
  secret: string,
  submit: string,
) {
  const code = dialog.getByLabel('Authenticator code');
  if (!(await code.isVisible())) await dialog.getByRole('button', { name: submit }).click();
  await expect(code).toBeVisible();
  await code.fill(await freshCode(secret));
  await dialog.getByRole('button', { name: submit }).click();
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

test('the operator publishes a material ToS version; the bakery Owner is told, reads and accepts it; the operator withdraws it (AC-9, AC-10)', async ({
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  const consoleContext = await browser.newContext();
  const page = await consoleContext.newPage();
  const secret = await operatorSignIn(page);
  const label = `e2e-${testInfo.project.name.replace(/[^a-z]/gi, '').toLowerCase()}-${runTag()}`;

  // SCR-OPS-009: the nav entry, four document cards.
  await page.getByRole('link', { name: 'Legal documents' }).click();
  await expect(page.getByRole('heading', { name: 'Legal documents', level: 1 })).toBeVisible();
  await settled(page);
  for (const title of [
    'Terms of Service',
    'Acceptable Use Policy',
    'Data Processing Agreement',
    'Sub-processors',
  ])
    await expect(page.getByRole('heading', { name: title, level: 2 })).toBeVisible();
  await ageStepUp();
  await withdrawLeftover(page, secret);
  await axeBothWidths(page);

  // Publish: material, so the date's minimum is 30 days out and Owners are emailed.
  await ageStepUp();
  await page.getByRole('button', { name: 'Publish new version of Terms of Service' }).click();
  const publish = page.getByRole('dialog', { name: 'Publish Terms of Service version' });
  await publish.getByLabel('Version label').fill(label);
  await publish.getByLabel("What's changing").fill('Clearer wording about refunds.');
  await publish.getByLabel('This is a material change').check();
  const date = publish.getByLabel('Takes effect on (Singapore date)');
  const earliest = await date.getAttribute('min');
  expect(earliest).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await date.fill(earliest!);
  await expect(publish.getByTestId('recipients-line')).toHaveText(
    'Emails the Owner of every business now, and the Owner must accept it.',
  );
  const since = new Date(Date.now() - 1000);
  await stepUpAndSubmit(publish, secret, 'Publish version');
  await expect(publish).toBeHidden();

  // The version page: focus on its title, scheduled, the frozen email text.
  const heading = page.getByRole('heading', { name: `Terms of Service ${label}`, level: 1 });
  await expect(heading).toBeFocused();
  await expect(page.locator('.tenant-head').getByText('Scheduled')).toBeVisible();
  await expect(page.getByTestId('legal-notice-text')).toContainText(label);
  const versionUrl = page.url();

  // The scheduler sends within a minute (LEGAL_SWEEP_MS 60 s).
  const [y, m, d] = earliest!.split('-').map(Number);
  const when = new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const text = await emailWithSubject(
    BAKERY_OWNER,
    since,
    `We're updating our Terms of Service (from ${when})`,
    180,
  );
  expect(text).toContain(label);
  expect(text).toContain(`/legal/tos?version=${label}`);

  // The bakery Owner: banner, the version's page, then accept on Privacy and data.
  const ownerContext = await browser.newContext({ baseURL: DASHBOARD });
  const tab = await ownerContext.newPage();
  await signIn(tab, BAKERY_OWNER);
  const banner = tab.getByTestId('terms-banner');
  await expect(banner).toContainText(`Updated terms take effect on ${when}.`);
  await tab.goto(`/legal/tos?version=${label}`);
  await expect(tab.getByRole('heading', { name: 'Terms of Service', level: 1 })).toBeVisible();
  await expect(tab.getByTestId('legal-version')).toHaveText(
    `Version ${label} · takes effect ${when}`,
  );
  await expect(tab.getByText('Clearer wording about refunds.')).toBeVisible();

  await tab.goto('/settings/privacy');
  const terms = tab.getByTestId('terms-tos');
  await expect(terms).toContainText(`Accept by ${when}`);
  await expect(terms).toContainText(`New version ${label}`);
  await expect(tab.locator('main[aria-busy="true"]')).toHaveCount(0);
  await axeBothWidths(tab);
  await tab.getByRole('button', { name: 'Review and accept' }).click();
  const accept = tab.getByRole('dialog', { name: 'Accept the updated terms' });
  await accept.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(accept.getByText('Tick the box to accept.')).toBeVisible();
  await accept.getByLabel(/^I have read and accept the Terms of Service/).check();
  await accept.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(accept).toBeHidden();
  await expect(tab.getByRole('heading', { name: 'Terms', level: 2 })).toBeFocused();
  await expect(tab.getByText('Thanks. The updated terms are accepted.')).toBeVisible();
  await expect(terms).toContainText(`Version ${label} · accepted`);
  await expect(banner).toHaveCount(0);
  await ownerContext.close();

  // The console: the bakery accepted; then withdraw the version.
  await page.goto(versionUrl);
  await settled(page);
  await page.getByLabel('All', { exact: true }).click();
  await expect(page.getByLabel('All', { exact: true })).toBeChecked();
  const row = page.getByRole('row', { name: new RegExp(`^${BAKERY_NAME}\\b`) });
  await expect(row).toContainText(/\d{4}, \d{1,2}:\d{2} [ap]m/);
  await axeBothWidths(page);

  await page.getByRole('link', { name: 'Legal documents' }).first().click();
  await settled(page);
  await ageStepUp();
  await page
    .getByRole('button', { name: 'Withdraw scheduled version of Terms of Service' })
    .click();
  const withdraw = page.getByRole('dialog', {
    name: `Withdraw Terms of Service version ${label}?`,
  });
  await expect(withdraw.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await stepUpAndSubmit(withdraw, secret, 'Withdraw version');
  await expect(withdraw).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Terms of Service', level: 2 })).toBeFocused();
  await expect(page.getByTestId('legal-tos-scheduled')).toHaveText(/None/);
  await consoleContext.close();
});
