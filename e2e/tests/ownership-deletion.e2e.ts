import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { Redis } from 'iovalkey';
import pg from 'pg';
import { expectNoSeriousA11yViolations, magicLinkFor, signIn, totp } from './support.ts';

/**
 * FEAT-010 AC-11 (AUTH-06, AUTH-07, UC-07; SCR-APP-053, SCR-APP-059, SCR-APP-060, SCR-OPS-002/003;
 * NFR-09): the bakery Owner invites a fresh Admin, asks them to take ownership (re-auth); the
 * Admin accepts from Home (re-auth) and sees the Owner-only page, then hands it back. The second
 * tenant's Owner schedules deletion (export step, typed name, re-auth) and sees the scheduled
 * state; another member sees the closed page; the operator console lists it as Deleting; the
 * Owner restores and lands on Channels. A new address per run; the spec restores the dev
 * tenants (ownership, deletion, live channels) and deactivates its member, even on failure.
 * Axe at 1440 px and 375 × 5000 (STATE.md). Nothing depends on the time of day.
 */
const CONSOLE = 'http://localhost:5174';
const OWNER = 'owner@kaki-bakery.test';
const SECOND_OWNER = 'owner@second-tenant.test';
const OPERATOR = 'operator@kakiagent.test';
const BAKERY = '11111111-1111-4111-8111-111111111111';
const BAKERY_NAME = 'Kaki Bakery';
const SECOND = '22222222-2222-4222-8222-222222222222';
const SECOND_NAME = 'Second Tenant Pte Ltd';

function ownerUrl(): string {
  if (process.env.DATABASE_OWNER_URL) return process.env.DATABASE_OWNER_URL;
  const env = readFileSync(new URL('../../packages/db/.env', import.meta.url), 'utf8');
  const url = /^DATABASE_OWNER_URL=(.+)$/m.exec(env)?.[1];
  if (!url) throw new Error('DATABASE_OWNER_URL is not set (run scripts/gen-local-env.mjs)');
  return url.trim();
}

let db: pg.Client;
let member = '';
let liveChannels: string[] = [];

/** Puts the dev tenants back as the seed has them, whatever state a failed run left. */
async function restoreDevTenants() {
  await db.query(
    `update ownership_transfers set status = 'cancelled', cancel_reason = 'owner', answered_at = now()
      where tenant_id in ($1, $2) and status = 'pending'`,
    [BAKERY, SECOND],
  );
  const ownerId = (await db.query(`select id from users where email = $1`, [OWNER])).rows[0]?.id;
  await db.query(
    `update memberships set role = 'admin'
      where tenant_id = $1 and role = 'owner' and user_id <> $2`,
    [BAKERY, ownerId],
  );
  await db.query(`update memberships set role = 'owner' where tenant_id = $1 and user_id = $2`, [
    BAKERY,
    ownerId,
  ]);
  await db.query(
    `update tenants set deletion_requested_at = null, deletion_requested_by = null,
            delete_after = null, deletion_reminded_at = null
      where id = $1 and purge_started_at is null`,
    [SECOND],
  );
  if (liveChannels.length)
    await db.query(`update channel_connections set state = 'live' where id = any($1::uuid[])`, [
      liveChannels,
    ]);
  if (member)
    await db.query(
      `update memberships set status = 'deactivated'
        where user_id = (select id from users where email = $1)`,
      [member],
    );
}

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

/** Each run enrols afresh: forget the operator's authenticator and sessions. */
async function resetOperatorTwoStep() {
  const op = `(select id from operators where email = $1)`;
  await db.query(
    `update operator_sessions set revoked_at = now() where operator_id = ${op} and revoked_at is null`,
    [OPERATOR],
  );
  await db.query(`delete from operator_recovery_codes where operator_id = ${op}`, [OPERATOR]);
  await db.query(
    `update operators
        set totp_secret_ciphertext = null, totp_key_ref = null, totp_confirmed_at = null,
            last_used_step = null, failed_attempts = 0, locked_until = null
      where email = $1`,
    [OPERATOR],
  );
}

/** Stands in for ten minutes passing: each sensitive action asks to confirm (AUTH-03). */
async function ageReauth(email: string) {
  await db.query(
    `update sessions set reauth_at = now() - interval '11 minutes'
      where user_id = (select id from users where email = $1)`,
    [email],
  );
}

/** Answers "Confirm it's you" with an emailed link in a second tab. */
async function confirmByEmail(page: Page, context: BrowserContext, email: string) {
  const reauth = page.getByRole('dialog', { name: "Confirm it's you" });
  await expect(reauth).toBeVisible();
  const since = new Date(Date.now() - 1000);
  await reauth.getByRole('button', { name: 'Email me a link' }).click();
  await expect(reauth.getByRole('status')).toContainText('Check your email.');
  const tab = await context.newPage();
  await tab.goto(await magicLinkFor(email, since));
  await expect(tab.getByRole('heading', { name: "You're confirmed" })).toBeVisible();
  await tab.close();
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

/** Invites `email` from Team and returns the emailed link. */
async function invite(page: Page, email: string, role: 'Admin' | 'Agent') {
  const since = new Date(Date.now() - 1000);
  await page.goto('/settings/team');
  await page.getByRole('button', { name: 'Invite someone' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Invite someone' });
  await dialog.getByLabel('Email address').fill(email);
  await dialog.getByRole('radio', { name: new RegExp(`^${role}`) }).check();
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: `Invitation sent to ${email}.` }),
  ).toBeVisible();
  return magicLinkFor(email, since, 'invite');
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

/** Signs the dev operator in through the emailed link and enrols an authenticator. */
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
}

test.beforeAll(async () => {
  db = new pg.Client({ connectionString: ownerUrl() });
  await db.connect();
  await restoreDevTenants();
});
test.afterAll(async () => {
  await restoreDevTenants();
  await db?.end();
});

test('ownership moves to an Admin and back; a business is scheduled for deletion and restored', async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(420_000);
  member = `owner-to-be+${test.info().project.name}-${Date.now()}@kaki-bakery.test`;

  // The bakery Owner invites a fresh Admin, who joins through the emailed sign-in link.
  await signIn(page, OWNER);
  const link = await invite(page, member, 'Admin');
  const adminContext = await browser.newContext();
  const admin = await adminContext.newPage();
  await admin.goto(link);
  await expect(admin.getByText(`Sign in as ${member} to join.`)).toBeVisible();
  const since = new Date(Date.now() - 1000);
  await admin.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await admin.goto(await magicLinkFor(member, since));
  await expect(admin).toHaveURL(/\/inbox$/);

  // SCR-APP-053: the Owner's page from Settings; a transfer needs a chosen Admin and re-auth.
  await page.goto('/settings');
  await page.getByRole('link', { name: /Ownership and deletion/ }).click();
  await expect(
    page.getByRole('heading', { name: 'Ownership and deletion', level: 1 }),
  ).toBeVisible();
  await expect(page.getByTestId('delete-card')).toBeVisible();
  await axeBothWidths(page);
  await ageReauth(OWNER);
  await page.getByRole('button', { name: 'Transfer ownership…' }).click();
  const transfer = page.getByRole('dialog', { name: 'Transfer ownership' });
  await transfer.getByRole('button', { name: 'Send request' }).click();
  await expect(transfer.getByText('Choose an Admin.')).toBeVisible();
  await transfer.getByLabel(member, { exact: true }).check();
  await transfer.getByRole('button', { name: 'Send request' }).click();
  await confirmByEmail(page, context, OWNER);
  await expect(transfer).toBeHidden();
  await expect(page.getByText(`Request sent to ${member}.`)).toBeVisible();
  await expect(page.getByTestId('transfer-card')).toContainText(`Waiting for ${member} to accept`);

  // SCR-APP-060: the Admin reviews from Home and accepts (re-auth).
  await admin.goto('/');
  await expect(admin.getByTestId('incoming-transfer')).toContainText(
    'wants to make you the Owner of this business.',
  );
  await admin
    .getByTestId('incoming-transfer')
    .getByRole('link', { name: /^Review/ })
    .click();
  await expect(admin).toHaveURL(new RegExp(`/ownership/accept\\?workspace=${BAKERY}$`));
  await expect(
    admin.getByRole('heading', { name: `Become the Owner of ${BAKERY_NAME}?`, level: 1 }),
  ).toBeVisible();
  await axeBothWidths(admin);
  await ageReauth(member);
  await admin.getByRole('button', { name: 'Accept and become Owner' }).click();
  await confirmByEmail(admin, adminContext, member);
  await expect(admin).toHaveURL(/\/settings\/ownership$/);
  await expect(admin.getByText(`You're now the Owner of ${BAKERY_NAME}.`)).toBeVisible();
  await expect(admin.getByTestId('delete-card')).toBeVisible();

  // The new Owner hands it back; the old Owner, now an Admin, accepts.
  await ageReauth(member);
  await admin.getByRole('button', { name: 'Transfer ownership…' }).click();
  const back = admin.getByRole('dialog', { name: 'Transfer ownership' });
  await back.getByLabel(new RegExp(`${OWNER.replace(/[.+]/g, '\\$&')}$`)).check();
  await back.getByRole('button', { name: 'Send request' }).click();
  await confirmByEmail(admin, adminContext, member);
  await expect(back).toBeHidden();
  // The request is sent once the re-auth lands; wait for it before the old Owner looks.
  await expect(admin.getByTestId('transfer-card')).toContainText('Waiting for');
  await page.goto(`/ownership/accept?workspace=${BAKERY}`);
  await expect(
    page.getByRole('heading', { name: `Become the Owner of ${BAKERY_NAME}?`, level: 1 }),
  ).toBeVisible();
  await ageReauth(OWNER);
  await page.getByRole('button', { name: 'Accept and become Owner' }).click();
  await confirmByEmail(page, context, OWNER);
  await expect(page).toHaveURL(/\/settings\/ownership$/);
  await expect(page.getByTestId('delete-card')).toBeVisible();

  // The second tenant gets the same person as an Agent, the member who sees the closed page.
  const secondContext = await browser.newContext();
  const second = await secondContext.newPage();
  await signIn(second, SECOND_OWNER);
  const secondLink = await invite(second, member, 'Agent');
  await admin.goto(secondLink);
  await admin.getByRole('button', { name: `Join ${SECOND_NAME}` }).click();
  await expect(admin.getByTestId('tenant-name')).toHaveText(SECOND_NAME);
  liveChannels = (
    await db.query(`select id from channel_connections where tenant_id = $1 and state = 'live'`, [
      SECOND,
    ])
  ).rows.map((r: { id: string }) => r.id);

  // Delete: the export step, the typed name, re-auth; then the scheduled state (D5).
  await second.goto('/settings/ownership');
  await second.getByRole('button', { name: 'Delete business…' }).click();
  const before = second.getByRole('dialog', { name: 'Before you delete' });
  await expect(before.getByTestId('delete-export-state')).toHaveText(
    /No export yet|Export ready until|Export in progress/,
  );
  await before.getByRole('button', { name: 'Continue' }).click();
  const confirm = second.getByRole('dialog', { name: `Delete ${SECOND_NAME}?` });
  await expect(confirm.getByText("This can't be undone.", { exact: false })).toBeVisible();
  const deleteButton = confirm.getByRole('button', { name: 'Delete business', exact: true });
  await expect(deleteButton).toBeDisabled();
  await confirm.getByLabel(/to confirm$/).fill('Second Tenant');
  await expect(deleteButton).toBeDisabled();
  await confirm.getByLabel(/to confirm$/).fill(`  ${SECOND_NAME.toLowerCase()} `);
  await expect(deleteButton).toBeEnabled();
  await ageReauth(SECOND_OWNER);
  await deleteButton.click();
  await confirmByEmail(second, secondContext, SECOND_OWNER);
  await expect(
    second.getByRole('heading', { name: 'Scheduled for deletion', level: 1 }),
  ).toBeVisible();
  await expect(second.getByTestId('deletion-banner')).toContainText(
    `${SECOND_NAME} will be deleted on`,
  );
  await expect(second.getByTestId('deletion-date')).toContainText('in 30 days');
  await expect(second.getByTestId('export-card')).toBeVisible();
  await axeBothWidths(second);

  // SCR-APP-059 for every other member: closed, with Switch business and Sign out.
  await admin.reload();
  await expect(
    admin.getByRole('heading', { name: `${SECOND_NAME} is scheduled for deletion`, level: 1 }),
  ).toBeVisible();
  await expect(admin.getByTestId('deletion-closed')).toContainText('only the Owner can restore');
  await expect(admin.getByRole('button', { name: `Switch to ${BAKERY_NAME}` })).toBeVisible();
  await axeBothWidths(admin);

  // SCR-OPS-002/003: the operator console shows the state; plan and suspend are gone.
  await resetOperatorLinkLimits();
  await resetOperatorTwoStep();
  const opsContext = await browser.newContext();
  const ops = await opsContext.newPage();
  await operatorSignIn(ops);
  await ops.goto(`${CONSOLE}/tenants?state=deleting`);
  const row = ops.getByRole('row', { name: new RegExp(SECOND_NAME) });
  await expect(row).toContainText('Deleting');
  await row.getByRole('link', { name: SECOND_NAME }).click();
  await expect(ops.getByTestId('deletion-alert')).toContainText('Only the Owner can restore it.');
  await expect(ops.getByRole('button', { name: 'Change plan…' })).toHaveCount(0);
  await expect(ops.getByRole('button', { name: 'Suspend…' })).toHaveCount(0);
  await opsContext.close();

  // Restore (re-auth): Channels, with what to turn back on.
  await ageReauth(SECOND_OWNER);
  await second.getByRole('button', { name: 'Restore business…' }).click();
  const restore = second.getByRole('alertdialog', { name: `Restore ${SECOND_NAME}?` });
  await restore.getByRole('button', { name: 'Restore business' }).click();
  await confirmByEmail(second, secondContext, SECOND_OWNER);
  await expect(second).toHaveURL(/\/settings\/channels$/);
  await expect(second.getByText(`${SECOND_NAME} is restored.`)).toBeVisible();
  await expect(second.getByTestId('reconnect-alert')).toHaveText(
    /Reconnect your channels|Turn your channels back on/,
  );

  // The Audit log words the events.
  await second.goto('/settings/audit');
  await expect(second.getByText('Business scheduled for deletion').first()).toBeVisible();
  await expect(second.getByText('Business restored').first()).toBeVisible();
  await secondContext.close();
  await adminContext.close();
});
