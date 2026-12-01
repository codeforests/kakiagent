import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { Redis } from 'iovalkey';
import pg from 'pg';
import { expectNoSeriousA11yViolations, magicLinkFor, signIn, totp } from './support.ts';

/**
 * FEAT-063 AC-9 (DSH-06, UC-33; SCR-APP-052, SCR-OPS-003/004, the support banner; NFR-09):
 * the dev Owner grants support access (re-auth) and every page shows the banner; the dev
 * operator opens a session from the tenant page behind step-up, reads a conversation and the
 * facts under the support banner; the Owner sees "Viewing now" and revokes; the operator's
 * next read shows "Support access ended". The spec makes its own conversation and fact, and
 * revokes any live grant before and after. Axe at 1440 px and 375 × 5000 (STATE.md).
 */
const CONSOLE = 'http://localhost:5174';
const OWNER = 'owner@kaki-bakery.test';
const OPERATOR = 'operator@kakiagent.test';
const BAKERY = '11111111-1111-4111-8111-111111111111';
const BAKERY_NAME = 'Kaki Bakery';

function ownerUrl(): string {
  if (process.env.DATABASE_OWNER_URL) return process.env.DATABASE_OWNER_URL;
  const env = readFileSync(new URL('../../packages/db/.env', import.meta.url), 'utf8');
  const url = /^DATABASE_OWNER_URL=(.+)$/m.exec(env)?.[1];
  if (!url) throw new Error('DATABASE_OWNER_URL is not set (run scripts/gen-local-env.mjs)');
  return url.trim();
}

let owner: pg.Client;

/** No live grant or open session for the bakery (other browsers' runs, reruns). */
async function endSupport() {
  await owner.query(
    `update support_sessions set ended_at = now(), end_reason = 'revoked'
      where tenant_id = $1 and ended_at is null`,
    [BAKERY],
  );
  await owner.query(
    `update support_grants set revoked_at = now()
      where tenant_id = $1 and revoked_at is null and expires_at > now()`,
    [BAKERY],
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

/** Stands in for ten minutes passing: granting needs a fresh re-auth (AUTH-03, D2). */
async function ageReauth(email: string) {
  await owner.query(
    `update sessions set reauth_at = now() - interval '11 minutes'
      where user_id = (select id from users where email = $1)`,
    [email],
  );
}

/** Answers "Confirm it's you" with an emailed link in a second tab. */
async function confirmByEmail(page: Page, context: BrowserContext) {
  const reauth = page.getByRole('dialog', { name: "Confirm it's you" });
  await expect(reauth).toBeVisible();
  const since = new Date(Date.now() - 1000);
  await reauth.getByRole('button', { name: 'Email me a link' }).click();
  await expect(reauth.getByRole('status')).toContainText('Check your email.');
  const tab = await context.newPage();
  await tab.goto(await magicLinkFor(OWNER, since));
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

/** Signs the dev operator in through the emailed link and enrols an authenticator. */
async function operatorSignIn(page: Page): Promise<string> {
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
  await endSupport();
  await resetOperatorLinkLimits();
  await resetOperatorTwoStep();
});
test.afterAll(async () => {
  await endSupport();
  await owner?.end();
});

test('Owner grants support access, operator reads under it, Owner revokes', async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(240_000);
  const tag = `${test.info().project.name}-${Date.now()}`;
  const visitorText = `Do you deliver to Punggol? (${tag})`;
  const question = `Support check ${tag}?`;
  const convId: string = (
    await owner.query(
      `insert into conversations (tenant_id, channel, visitor_id)
       values ($1, 'widget', gen_random_uuid()) returning id`,
      [BAKERY],
    )
  ).rows[0]!.id;
  await owner.query(
    `insert into messages (tenant_id, conversation_id, author, body) values ($1, $2, 'visitor', $3)`,
    [BAKERY, convId, visitorText],
  );

  // SCR-APP-052: the Owner's empty state, then Grant (validation, re-auth).
  await signIn(page, OWNER);
  const made = await page.request.post('/api/v1/kb/facts', {
    data: { type: 'faq', value: { question, answer: 'Yes, every weekday.' } },
  });
  expect(made.ok()).toBe(true);
  await page.goto('/settings');
  await page.getByRole('link', { name: /Support access/ }).click();
  await expect(page.getByRole('heading', { name: 'Support access', level: 1 })).toBeVisible();
  await expect(page.getByText('No one from support has access')).toBeVisible();
  await axeBothWidths(page);

  await ageReauth(OWNER);
  await page.getByRole('button', { name: 'Grant access…' }).click();
  const grant = page.getByRole('dialog', { name: 'Grant support access' });
  await grant.getByRole('button', { name: 'Grant access' }).click();
  await expect(grant.getByText('Choose at least one.').first()).toBeVisible();
  await grant.getByLabel(/^Conversations —/).check();
  await grant.getByLabel(/^Knowledge —/).check();
  await grant.getByLabel('4 hours', { exact: true }).check();
  await grant.getByLabel('What do you need help with? (optional)').fill('A fact looks wrong.');
  await grant.getByRole('button', { name: 'Grant access' }).click();
  await confirmByEmail(page, context);
  await expect(grant).toBeHidden();
  await expect(page.getByText(/^Support access granted until /)).toBeVisible();
  await expect(page.getByTestId('support-banner')).toContainText(
    'KakiAgent support can see your conversations and knowledge (read-only) until',
  );
  await expect(page.getByTestId('support-used-by')).toContainText('Not used yet');
  await axeBothWidths(page);

  // SCR-OPS-003: the operator opens a session behind step-up.
  const ops = await browser.newContext();
  const opsPage = await ops.newPage();
  const secret = await operatorSignIn(opsPage);
  await opsPage.goto(`${CONSOLE}/tenants/${BAKERY}`);
  const card = opsPage.getByTestId('ops-support-card');
  await expect(card).toContainText('Conversations and knowledge');
  await owner.query(
    `update operator_sessions set step_up_at = now() - interval '11 minutes'
      where operator_id = (select id from operators where email = $1) and revoked_at is null`,
    [OPERATOR],
  );
  await card.getByRole('button', { name: 'Open support session' }).click();
  const open = opsPage.getByRole('dialog', { name: `Open support session for ${BAKERY_NAME}` });
  const code = open.getByLabel('Authenticator code');
  if (!(await code.isVisible())) await open.getByRole('button', { name: 'Open session' }).click();
  await expect(code).toBeVisible();
  await code.fill(await freshCode(secret));
  await open.getByRole('button', { name: 'Open session' }).click();

  // SCR-OPS-004: the conversation list, one conversation, the knowledge tab.
  await expect(opsPage).toHaveURL(`${CONSOLE}/tenants/${BAKERY}/support`);
  await expect(opsPage.getByTestId('ops-support-banner')).toContainText(
    `Support access to ${BAKERY_NAME} · read-only`,
  );
  await expect(opsPage.getByTestId('support-conversations')).toBeVisible();
  await axeBothWidths(opsPage);
  await opsPage.goto(`${CONSOLE}/tenants/${BAKERY}/support/conversations/${convId}`);
  await expect(opsPage.getByTestId('support-thread')).toContainText(visitorText);
  await expect(
    opsPage.getByText('Read-only. Nothing you do here changes the conversation.'),
  ).toBeVisible();
  await axeBothWidths(opsPage);
  await opsPage.getByRole('link', { name: 'Knowledge' }).click();
  await opsPage.getByLabel('Search facts').fill(question);
  await opsPage.getByLabel('Search facts').press('Enter');
  await expect(opsPage.getByTestId('support-facts')).toContainText(question);
  await axeBothWidths(opsPage);

  // The Owner sees it in use, then revokes.
  await page.reload();
  await expect(page.getByTestId('support-used-by')).toContainText('Viewing now');
  await expect(page.getByTestId('support-banner')).toContainText('Viewing now.');
  await page.getByRole('button', { name: 'Revoke access…' }).click();
  const revoke = page.getByRole('alertdialog', { name: 'Revoke support access?' });
  await revoke.getByRole('button', { name: 'Revoke access' }).click();
  await expect(revoke).toBeHidden();
  await expect(page.getByText('Support access revoked.')).toBeVisible();
  await expect(page.getByTestId('support-banner')).toBeHidden();
  await expect(page.getByTestId('support-history')).toContainText('Revoked by');

  // The operator's next read ends the view.
  await opsPage.reload();
  await expect(opsPage.getByRole('heading', { name: 'Support access ended' })).toBeVisible();
  await expect(opsPage.getByText('The business revoked access.')).toBeVisible();
  await axeBothWidths(opsPage);
  await ops.close();

  // The Audit log words the support events (AC-7).
  await page.goto('/settings/audit');
  await expect(page.getByText('Support access granted').first()).toBeVisible();
  await expect(page.getByText('Support access revoked').first()).toBeVisible();
});
