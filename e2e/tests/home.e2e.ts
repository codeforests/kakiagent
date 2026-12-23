import { expect, test, type Browser, type Page } from '@playwright/test';
import { expectNoSeriousA11yViolations, openShadowRoots, signIn } from './support.ts';

/**
 * FEAT-065 §6 (DSH-01, DSH-08; UC-37; SCR-APP-013): Home's KPI tiles, "Needs you", Knowledge
 * health and usage for the Owner; the Agent's own-stats view; live refresh on an escalation.
 */

const WIDGET_HOST = 'http://localhost:5175/';
const OWNER = 'owner@kaki-bakery.test';
const AGENT = 'agent@kaki-bakery.test';

async function staff(browser: Browser, email: string) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await signIn(page, email);
  return page;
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

const tile = (page: Page, label: string) =>
  page.getByTestId('kpi-tiles').getByRole('link', { name: new RegExp(`^${label}`) });

const tileValue = async (page: Page, label: string) =>
  Number((await tile(page, label).locator('.kpi__value').innerText()).replace(/,/g, ''));

test('the Owner sees the tiles, Knowledge health and usage, and tiles link to their lists (AC-8, AC-10)', async ({
  browser,
}) => {
  const page = await staff(browser, OWNER);
  try {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
    await expect(page.getByTestId('home-updated')).toHaveText(/^Updated \d\d:\d\d$/);
    const tiles = page.getByTestId('kpi-tiles').getByRole('link');
    await expect(tiles).toHaveCount(5);
    for (const label of [
      'Conversations',
      'Answered by AI',
      'Escalations',
      'New leads',
      'Pending approvals',
    ])
      await expect(tile(page, label)).toBeVisible();

    // KB health has its four rows (AC-5 on screen).
    const kb = page.getByTestId('kb-health');
    for (const row of [
      'Facts needing review',
      'Conflicts',
      'Overdue for review',
      'Open corrections',
    ])
      await expect(kb.getByRole('link', { name: new RegExp(`^${row}`) })).toBeVisible();

    // The usage meters carry the same figures as GET /plan (AC-8).
    const plan = (await (await page.request.get('/api/v1/plan')).json()) as {
      usage: Record<
        'conversations' | 'pages' | 'files' | 'channels',
        { used: number; limit: number | null }
      >;
    };
    const usage = page.getByTestId('home-usage');
    for (const [label, key] of [
      ['Conversations', 'conversations'],
      ['Website pages', 'pages'],
      ['Files', 'files'],
      ['Channels', 'channels'],
    ] as const) {
      const { used, limit } = plan.usage[key];
      const count = used.toLocaleString('en-SG');
      // An unlimited figure has no track (no meter role): the count and "Unlimited" in text.
      if (limit === null)
        await expect(
          usage.locator('.kaki-meter').filter({ hasText: new RegExp(`^${label}`) }),
        ).toContainText(`${count} · Unlimited`);
      else
        await expect(usage.getByRole('meter', { name: label, exact: true })).toHaveAttribute(
          'aria-valuetext',
          new RegExp(`^${count} of ${limit.toLocaleString('en-SG')} `),
        );
    }
    await expect(usage.getByRole('link', { name: 'See plan and usage' })).toHaveAttribute(
      'href',
      '/settings/plan',
    );

    await axeBothWidths(page);

    // Tiles go to the filtered lists (AC-10).
    for (const [label, url] of [
      ['Escalations', /\/inbox\?view=escalated$/],
      ['Answered by AI', /\/inbox\?view=closed$/],
      ['New leads', /\/leads$/],
      ['Pending approvals', /\/approvals$/],
    ] as const) {
      await tile(page, label).click();
      await expect(page).toHaveURL(url);
      await page.goto('/');
    }
    await kb.getByRole('link', { name: /^Conflicts/ }).click();
    await expect(page).toHaveURL(/\/review\/conflicts$/);
  } finally {
    await page.context().close();
  }
});

test('an escalation raised while Home is open shows without a reload (AC-9)', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const page = await staff(browser, OWNER);
  const visitorContext = await browser.newContext();
  try {
    await page.goto('/');
    await expect(tile(page, 'Escalations')).toBeVisible();
    const before = await tileValue(page, 'Escalations');
    let reloaded = false;
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) reloaded = true;
    });

    const visitor = await visitorContext.newPage();
    await openShadowRoots(visitor);
    await visitor.goto(WIDGET_HOST);
    await visitor.getByRole('button', { name: /^Chat with / }).click();
    const panel = visitor.getByRole('dialog');
    await panel.getByRole('button', { name: 'Chat options' }).click();
    await panel.getByRole('menuitem', { name: 'Talk to a person' }).click();

    // The socket's conversation event refetches Home well inside the 60 s poll.
    await expect.poll(() => tileValue(page, 'Escalations'), { timeout: 30_000 }).toBe(before + 1);
    await expect(page.getByTestId('needs-you')).toContainText('is waiting for a person');
    expect(reloaded).toBe(false);
  } finally {
    await visitorContext.close();
    await page.context().close();
  }
});

test('the Agent sees their own stats without AI resolution, leads, KB health or usage (AC-6, AC-10)', async ({
  browser,
}) => {
  const page = await staff(browser, AGENT);
  try {
    await page.goto('/');
    await expect(tile(page, 'Conversations you replied in')).toBeVisible();
    await expect(tile(page, 'Escalations to you')).toBeVisible();
    await expect(tile(page, 'Answered by AI')).toHaveCount(0);
    await expect(tile(page, 'New leads')).toHaveCount(0);
    await expect(page.getByTestId('kb-health')).toHaveCount(0);
    await expect(page.getByTestId('home-usage')).toHaveCount(0);
    await expect(page.getByTestId('needs-you')).toBeVisible();
    await axeBothWidths(page);
  } finally {
    await page.context().close();
  }
});
