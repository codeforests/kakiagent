import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import pg from 'pg';
import { expectNoSeriousA11yViolations, magicLinkFor, signIn } from './support.ts';

/**
 * FEAT-059 §6 (AC-10, AC-11; GOV-06; SCR-APP-047 p): the dev Owner sees the "How long we keep
 * data" card with the defaults, lengthens a period (saved directly, no confirm), then shortens
 * one: the confirm shows what tonight's clean-up deletes, then re-auth, then it saves. The
 * hosted privacy notice shows the saved periods. An Agent gets the page's no-access state.
 * axe at 1440 and 375 × 5000 (tall: the fixed tab bar). The spec starts from "never saved"
 * and puts the tenant's row back afterwards, so later specs see what they saw before.
 */
const OWNER = 'owner@kaki-bakery.test';
const AGENT = 'agent@kaki-bakery.test';
const BAKERY = '11111111-1111-4111-8111-111111111111';
const API = 'http://localhost:3000';

function ownerUrl(): string {
  if (process.env.DATABASE_OWNER_URL) return process.env.DATABASE_OWNER_URL;
  const env = readFileSync(new URL('../../packages/db/.env', import.meta.url), 'utf8');
  const url = /^DATABASE_OWNER_URL=(.+)$/m.exec(env)?.[1];
  if (!url) throw new Error('DATABASE_OWNER_URL is not set (run scripts/gen-local-env.mjs)');
  return url.trim();
}

let owner: pg.Client;
/** The tenant's row before the spec (the nightly run may have written one). */
let before: Record<string, unknown> | undefined;
test.beforeAll(async () => {
  owner = new pg.Client({ connectionString: ownerUrl() });
  await owner.connect();
  before = (
    await owner.query(`delete from retention_settings where tenant_id = $1 returning *`, [BAKERY])
  ).rows[0];
});
test.afterAll(async () => {
  await owner.query(`delete from retention_settings where tenant_id = $1`, [BAKERY]);
  if (before) {
    const cols = Object.keys(before);
    await owner.query(
      `insert into retention_settings (${cols.map((c) => `"${c}"`).join(', ')})
       values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
      cols.map((c) => before![c]),
    );
  }
  await owner?.end();
});

/** Stands in for ten minutes passing: shortening needs a fresh re-auth (AUTH-03). */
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

test('the owner lengthens, then shortens, how long data is kept', async ({
  page,
  context,
  request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, OWNER);
  await page.goto('/settings/privacy');
  const card = page.getByRole('region', { name: 'How long we keep data' });
  const conversations = card.getByLabel('Conversations and attachments');
  const leads = card.getByLabel('Leads');

  // Never saved: the defaults, marked (AC-11).
  await expect(card.getByText('Default', { exact: true })).toBeVisible();
  await expect(conversations).toHaveValue('24');
  await expect(leads).toHaveValue('24');
  await expect(conversations).toHaveAccessibleDescription(
    'Deleted this long after the last message.',
  );
  await expect(card.getByTestId('retention-last')).toContainText('Last clean-up');
  await expect(card.getByTestId('retention-next')).toContainText(
    /Tonight at 3:00 am|In progress|\d{1,2} \w{3} at 3:00 am/,
  );
  const save = card.getByRole('button', { name: 'Save' });
  await expect(save).toBeDisabled();
  await expectNoSeriousA11yViolations(page);
  await page.setViewportSize({ width: 375, height: 5000 });
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expectNoSeriousA11yViolations(page);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Longer: saved directly, no confirm and no re-auth (AC-11).
  await conversations.selectOption({ label: '3 years' });
  await save.click();
  await expect(page.getByRole('status').filter({ hasText: 'Retention saved' })).toHaveText(
    'Retention saved.',
  );
  await expect(card.getByText('Default', { exact: true })).toHaveCount(0);
  await expect(conversations).toHaveValue('36');

  // Shorter: the confirm says what goes tonight, then re-auth, then it saves (AC-11).
  await ageReauth(OWNER);
  await leads.selectOption({ label: '1 year' });
  await save.click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete older data tonight?' });
  await expect(confirm.getByTestId('retention-confirm-body')).toHaveText(
    /^(Nothing is old enough to delete yet\.|At tonight's clean-up we'll delete .+ older than the new periods)/,
  );
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectNoSeriousA11yViolations(page);
  await confirm.getByRole('button', { name: 'Shorten and delete' }).click();
  await confirmByEmail(page, context);
  await expect(page.getByRole('status').filter({ hasText: 'Retention saved' })).toHaveText(
    'Retention saved. Older data will be deleted tonight.',
  );
  await expect(leads).toHaveValue('12');
  await expect(confirm).toHaveCount(0);

  // The hosted notice states the saved periods (AC-10).
  const notice = await request.get(`${API}/privacy/wk_dev_bakery`);
  expect(notice.status()).toBe(200);
  const html = await notice.text();
  expect(html).toContain(
    'We delete chat conversations and their attachments 3 years after the last message, and enquiry details 1 year after your last contact with us',
  );

  // The change is in the audit log with its words (AC-11).
  await page.goto('/settings/audit');
  const entry = page.locator('[data-testid="audit-row"][data-event="retention.updated"]').first();
  await expect(entry).toContainText('Retention periods changed');
});

test('an agent has no access to retention settings', async ({ page }) => {
  await signIn(page, AGENT);
  await page.goto('/settings/privacy');
  await expect(
    page.getByRole('heading', { name: "You can't change privacy settings" }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'How long we keep data' })).toHaveCount(0);
});
