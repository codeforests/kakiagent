import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { Redis } from 'iovalkey';
import pg from 'pg';
import { expectNoSeriousA11yViolations, magicLinkFor, openShadowRoots, totp } from './support.ts';

/**
 * FEAT-071 AC-10, AC-11 (GOV-13, UC-34; SCR-WGT-002 rate-limited, SCR-OPS-006): a widget
 * visitor opens a chat in the panel (with the signals header), then sends through the api
 * until 10 messages are refused (20 a minute per visitor); the next send in the panel shows
 * the polite notice with the text kept and Send held, then released. The dev operator sees
 * the bakery's `message_limit` alert on Alerts, acknowledges it, and finds it under
 * Acknowledged. Axe at 1440 px and 375 × 5000 (STATE.md). The bakery's message flags and
 * hour counters are cleared first, so each browser project raises its own alert.
 */
const CONSOLE = 'http://localhost:5174';
const API = 'http://localhost:3000';
const WIDGET_HOST = 'http://localhost:5175/';
const WIDGET_ORIGIN = 'http://localhost:5175';
const OPERATOR = 'operator@kakiagent.test';
const BAKERY = '11111111-1111-4111-8111-111111111111';
const BAKERY_NAME = 'Kaki Bakery';
const NOTICE = "You're sending messages quickly. Please wait a moment, then send again.";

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

/** The bakery's message flags and their hour counters (alerts dedupe per SGT hour). */
async function clearMessageFlags() {
  await owner.query(
    `delete from operator_alerts where target_tenant_id = $1 and kind = 'message_limit'`,
    [BAKERY],
  );
  for (const k of ['wmx', 'wmv', 'wmvn']) await valkeyDel(`rl:${k}:${BAKERY}:*`);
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
  owner = new pg.Client({ connectionString: ownerUrl() });
  await owner.connect();
});
test.beforeEach(async () => {
  await clearMessageFlags();
  await valkeyDel('rl:ops:*');
  await resetOperatorTwoStep();
});
test.afterAll(async () => {
  await owner?.end();
});

test('a fast visitor is held politely; the operator sees and acknowledges the flag (AC-10, AC-11)', async ({
  browser,
}) => {
  test.setTimeout(240_000);

  // The visitor opens a chat in the panel; the create request carries the signals (D3).
  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  await openShadowRoots(visitor);
  await visitor.goto(WIDGET_HOST);
  await visitor.getByRole('button', { name: /^Chat with / }).click();
  const panel = visitor.getByRole('dialog');
  const created = visitor.waitForResponse(
    (r) => r.url().endsWith('/widget/v1/conversations') && r.request().method() === 'POST',
  );
  await panel.getByLabel('Message').fill('what are your opening hours?');
  await panel.getByRole('button', { name: 'Send' }).click();
  const createdRes = await created;
  expect(createdRes.request().headers()['x-kaki-signals']).toMatch(/^v1;w[01];i1;t\d+$/);
  const { conversationId } = (await createdRes.json()) as { conversationId: string };
  const authorization = createdRes.request().headers()['authorization']!;
  await expect(panel.locator('[data-author="visitor"]').last()).toContainText('opening hours');

  // The same visitor sends through the api until 10 messages are refused (AC-1, AC-5).
  let refused = 0;
  for (let i = 0; i < 60 && refused < 10; i++) {
    const res = await visitor.request.post(
      `${API}/widget/v1/conversations/${conversationId}/messages`,
      {
        headers: { authorization, origin: WIDGET_ORIGIN, 'content-type': 'application/json' },
        data: { text: `do you have pandan cake? (${i})`, clientMessageId: randomUUID() },
      },
    );
    if (res.status() === 429) {
      refused++;
      expect(res.headers()['retry-after']).toMatch(/^\d+$/);
    } else expect(res.status()).toBe(201);
  }
  expect(refused).toBe(10);

  // The panel's next send is held: notice, text kept, Send held, then released (AC-10).
  const input = panel.getByLabel('Message');
  const send = panel.getByRole('button', { name: 'Send' });
  await input.fill('one more question about cakes');
  await send.click();
  const notice = panel.getByRole('status').filter({ hasText: NOTICE });
  await expect(notice).toBeVisible();
  await expect(input).toHaveValue('one more question about cakes');
  await expect(send).toHaveAttribute('aria-disabled', 'true');
  await expect(
    panel.locator('[data-author="visitor"]', { hasText: 'one more question' }),
  ).toHaveCount(0);
  await expect(send).not.toHaveAttribute('aria-disabled', 'true', { timeout: 65_000 });
  await expect(notice).toHaveCount(0);
  await expect(input).toHaveValue('one more question about cakes');
  await visitorContext.close();

  // The operator finds the bakery's flag on Alerts (AC-11).
  const opsContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const ops = await opsContext.newPage();
  await operatorSignIn(ops);
  await ops.getByRole('link', { name: /^Alerts \d+ open$/ }).click();
  await expect(ops).toHaveURL(`${CONSOLE}/alerts`);
  await expect(ops.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
  const row = ops
    .getByRole('row')
    .filter({ hasText: BAKERY_NAME })
    .filter({ hasText: 'Message limit hit' });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/\d+ messages refused from 1 visitor in the hour from \d{2}:00/);
  await expect(row).toContainText('Open');
  await axeBothWidths(ops);

  // The kind filter keeps it; acknowledging removes it from Open and keeps focus (AC-11).
  await ops.getByLabel('Kind').selectOption({ label: 'Message limit hit' });
  await expect(ops).toHaveURL(/kind=message_limit/);
  await expect(row).toHaveCount(1);
  await row
    .getByRole('button', { name: `Acknowledge Message limit hit for ${BAKERY_NAME}` })
    .click();
  await expect(ops.getByRole('status').filter({ hasText: 'Alert acknowledged' })).toBeAttached();
  await expect(row).toHaveCount(0);
  await expect(ops.locator(':focus')).toHaveCount(1);
  expect(await ops.evaluate(() => document.activeElement === document.body)).toBe(false);

  // Under Acknowledged it says who and when.
  // The radios follow the URL, so React re-renders them a tick after the click: click, then
  // wait for the checked state (as insights.e2e.ts does), rather than check()'s instant test.
  const acknowledged = ops.getByRole('radio', { name: 'Acknowledged', exact: true });
  await acknowledged.click();
  await expect(ops).toHaveURL(/state=acknowledged/);
  await expect(acknowledged).toBeChecked();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/Acknowledged by .+, \d{1,2} \w{3} \d{4}/);
  await expect(row.getByRole('button', { name: /^Acknowledge/ })).toHaveCount(0);
  await axeBothWidths(ops);
  await opsContext.close();
});
