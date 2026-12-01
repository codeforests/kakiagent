import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import pg from 'pg';
import { expectNoSeriousA11yViolations, magicLinkFor, signIn } from './support.ts';

/**
 * FEAT-062 §6 (AC-5, AC-11; GOV-12, UC-24; SCR-APP-051): the dev Owner requests a full export
 * (re-auth), watches it run on the local ingest-worker until it is ready, then downloads the
 * ZIP (re-auth) and finds `manifest.json` in it; the audit log words the request. Seeded rows
 * show the expired, failed and too-many states; an Agent gets the no-access state. axe at
 * 1440 and 375 × 5000 (tall: the fixed tab bar). Each test starts with no exports for the
 * tenant and the spec removes its rows afterwards, so every browser's run gets 3 requests.
 */
const OWNER = 'owner@kaki-bakery.test';
const AGENT = 'agent@kaki-bakery.test';
const BAKERY = '11111111-1111-4111-8111-111111111111';

function ownerUrl(): string {
  if (process.env.DATABASE_OWNER_URL) return process.env.DATABASE_OWNER_URL;
  const env = readFileSync(new URL('../../packages/db/.env', import.meta.url), 'utf8');
  const url = /^DATABASE_OWNER_URL=(.+)$/m.exec(env)?.[1];
  if (!url) throw new Error('DATABASE_OWNER_URL is not set (run scripts/gen-local-env.mjs)');
  return url.trim();
}

let owner: pg.Client;
const clearExports = () => owner.query(`delete from tenant_exports where tenant_id = $1`, [BAKERY]);
test.beforeAll(async () => {
  owner = new pg.Client({ connectionString: ownerUrl() });
  await owner.connect();
});
test.beforeEach(async () => {
  await clearExports();
});
test.afterAll(async () => {
  await clearExports();
  await owner?.end();
});

/** Stands in for ten minutes passing: request and download need a fresh re-auth (AUTH-03). */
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

/** Seeds an export row for the dev Owner (states the worker would take minutes to reach). */
async function seed(status: 'failed' | 'expired', minutesAgo: number) {
  await owner.query(
    `insert into tenant_exports
       (tenant_id, requested_by, status, requested_at, ready_at, expires_at, failed_at, failure)
     select $1, u.id, $2,
            now() - make_interval(mins => $3),
            case when $2 = 'expired' then now() - interval '25 hours' end,
            case when $2 = 'expired' then now() - interval '1 hour' end,
            case when $2 = 'failed' then now() - make_interval(mins => $3) end,
            case when $2 = 'failed' then 'internal' end
       from users u where u.email = $4`,
    [BAKERY, status, minutesAgo, OWNER],
  );
}

async function axeBothWidths(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
  await page.setViewportSize({ width: 375, height: 5000 });
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expectNoSeriousA11yViolations(page);
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('the owner exports all data and downloads the ZIP', async ({ page, context }) => {
  // The ingest-worker builds the ZIP: allow for the worker picking the job up.
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, OWNER);

  // Settings › Privacy and data links to the page (managers only).
  await page.goto('/settings');
  await page.getByRole('link', { name: /Export all data/ }).click();
  await expect(page).toHaveURL(/\/settings\/export$/);
  const card = page.getByRole('region', { name: 'Your data export' });
  await expect(page.getByRole('region', { name: "What's in the export" })).toContainText(
    'Passwords, channel tokens and connection secrets are not included.',
  );

  // Idle (AC-11).
  await expect(card).toContainText("We'll put all your business data in one ZIP file");
  const start = card.getByRole('button', { name: 'Export all data' });
  await expect(start).toBeEnabled();
  await axeBothWidths(page);

  // Request with re-auth (AC-11).
  await ageReauth(OWNER);
  await start.click();
  await confirmByEmail(page, context);
  await expect(page.getByRole('status').filter({ hasText: 'Export started' })).toHaveText(
    "Export started. We'll email you when it's ready.",
  );

  // Queued or running: the badge and the progress bar (the request's answer shows it at once;
  // the job travels outbox → queue → worker before it can finish), then ready after polling.
  await expect(card.getByText('Preparing', { exact: true })).toBeVisible();
  await expect(card.getByRole('progressbar', { name: 'Export progress' })).toBeVisible();
  await expect(card).toContainText("You can leave this page. We'll email");
  await expect(card.getByText('Ready', { exact: true })).toBeVisible({ timeout: 180_000 });
  await expect(card.getByTestId('export-expires')).toContainText(/in (2[0-4]|1?\d) hours?/);
  await axeBothWidths(page);

  // Download with re-auth: a ZIP with manifest.json (AC-5).
  await ageReauth(OWNER);
  const download = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download ZIP' }).click();
  await confirmByEmail(page, context);
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.zip$/);
  const bytes = readFileSync((await file.path())!);
  expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
  expect(bytes.includes(Buffer.from('manifest.json'))).toBe(true);
  await expect(page.getByRole('status').filter({ hasText: 'Download started' })).toBeVisible();
  // One of three requests is used: "Export again" stays enabled.
  await expect(card.getByRole('button', { name: 'Export again' })).toBeEnabled();

  // The audit log words the request.
  await page.goto('/settings/audit');
  const entry = page.locator('[data-testid="audit-row"][data-event="export.requested"]').first();
  await expect(entry).toContainText('Requested a full data export');
});

test('expired, failed and too many requests', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, OWNER);

  // Expired: the file is gone, a new export can be requested (AC-11).
  await seed('expired', 26 * 60);
  await page.goto('/settings/export');
  const card = page.getByRole('region', { name: 'Your data export' });
  await expect(card.getByText('Expired', { exact: true })).toBeVisible();
  await expect(card).toContainText(/This export expired on .+ and its file was deleted\./);
  await expect(card.getByRole('button', { name: 'Export all data' })).toBeEnabled();

  // Three failed requests in the last 24 hours: the failed alert and no request left.
  await clearExports();
  await seed('failed', 30);
  await seed('failed', 20);
  await seed('failed', 10);
  await page.reload();
  await expect(card.getByTestId('export-failed')).toContainText("The export didn't finish.");
  await expect(card.getByTestId('export-failed')).toContainText('Something went wrong');
  const retry = card.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeDisabled();
  await expect(retry).toHaveAccessibleDescription(
    /^You can request up to 3 exports a day\. Next one from \d{1,2}:\d{2} [ap]m, \d{1,2} \w{3}\.$/,
  );
  await axeBothWidths(page);
});

test('an agent has no access to the export page', async ({ page }) => {
  await signIn(page, AGENT);
  await page.goto('/settings');
  await expect(page.getByRole('link', { name: /Export all data/ })).toHaveCount(0);
  await page.goto('/settings/export');
  await expect(
    page.getByRole('heading', { name: "You don't have access to this page" }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Your data export' })).toHaveCount(0);
});
