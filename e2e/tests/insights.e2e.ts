import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { expectNoSeriousA11yViolations, openShadowRoots, signIn } from './support.ts';

/**
 * FEAT-066 §6 (DSH-02, APR-05; UC-37; SCR-APP-034): Insights' range presets and custom range in
 * the URL, the widget trend counting a new conversation, the CSV matching the page, and the
 * Agent's own-stats view.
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

const loaded = (page: Page) => expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);

async function axeBothWidths(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loaded(page);
  await expectNoSeriousA11yViolations(page);
  // A tall viewport at phone width: the fixed tab bar would otherwise overlap targets.
  await page.setViewportSize({ width: 375, height: 5000 });
  await loaded(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await expectNoSeriousA11yViolations(page);
  await page.setViewportSize({ width: 1440, height: 900 });
}

const tiles = (page: Page) => page.getByTestId('insights-tiles');
const tileValue = async (page: Page, label: string) =>
  Number(
    (
      await tiles(page)
        .locator('li', { has: page.getByText(label, { exact: true }) })
        .locator('.kpi__value')
        .innerText()
    ).replace(/,/g, ''),
  );
const widgetTotal = async (page: Page) =>
  Number(
    (
      await page
        .getByTestId('insights-trend')
        .locator('.trend-row', { hasText: 'Website chat' })
        .locator('.trend-row__total')
        .innerText()
    ).replace(/,/g, ''),
  );
const search = (page: Page) => new URL(page.url()).searchParams;

test('presets and a custom range drive the URL and the range caption (AC-11)', async ({
  browser,
}) => {
  const page = await staff(browser, OWNER);
  try {
    await page.goto('/insights');
    await expect(page.getByRole('heading', { name: 'Insights', level: 1 })).toBeVisible();
    // No dates: the last 30 days, written into the URL.
    await expect.poll(() => search(page).get('from')).not.toBeNull();
    const to = search(page).get('to')!;
    await expect(page.getByRole('radio', { name: '30 days' })).toBeChecked();
    await loaded(page);

    await page.getByRole('radio', { name: '7 days' }).click();
    await expect(page.getByRole('radio', { name: '7 days' })).toBeChecked();
    await expect(page.getByRole('radio', { name: '7 days' })).toBeFocused();
    await expect.poll(() => search(page).get('to')).toBe(to);
    await expect(tiles(page)).toContainText('7 days');

    await page.getByRole('radio', { name: '90 days' }).click();
    await expect(page.getByRole('radio', { name: '90 days' })).toBeChecked();
    await expect(tiles(page)).toContainText('90 days');
    const from90 = search(page).get('from')!;
    expect((Date.parse(to) - Date.parse(from90)) / 86_400_000 + 1).toBe(90);

    // Custom: an end before the start is refused inline, focus on the first bad field.
    await page.getByRole('radio', { name: 'Custom' }).click();
    const fromField = page.getByLabel('From', { exact: true });
    const toField = page.getByLabel('To', { exact: true });
    await fromField.fill(to);
    await toField.fill(from90);
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByText('The start date must be on or before the end date.')).toBeVisible();
    await expect(fromField).toBeFocused();
    await expect(fromField).toHaveAttribute('aria-invalid', 'true');

    // A custom range equal to a preset selects that preset.
    await fromField.fill(new Date(Date.parse(to) - 6 * 86_400_000).toISOString().slice(0, 10));
    await toField.fill(to);
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByRole('radio', { name: '7 days' })).toBeChecked();

    // Any other range stays Custom.
    await page.getByRole('radio', { name: 'Custom' }).click();
    await page
      .getByLabel('From', { exact: true })
      .fill(new Date(Date.parse(to) - 13 * 86_400_000).toISOString().slice(0, 10));
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByRole('button', { name: 'Apply' })).toBeFocused();
    await expect(page.getByRole('radio', { name: 'Custom' })).toBeChecked();
    await expect(page.getByTestId('insights-range')).toContainText('Singapore time');
    await expect(tiles(page)).toContainText('14 days');

    // Back returns to the 7-day preset, twice back to 90 days.
    await page.goBack();
    await expect(page.getByRole('radio', { name: '7 days' })).toBeChecked();
    await page.goBack();
    await expect(page.getByRole('radio', { name: '90 days' })).toBeChecked();

    // A hand-edited, invalid range falls back to the last 30 days.
    await page.goto('/insights?from=2026-13-01&to=nope');
    await expect(page.getByRole('radio', { name: '30 days' })).toBeChecked();
    await expect.poll(() => search(page).get('to')).toBe(to);
  } finally {
    await page.context().close();
  }
});

test('a new widget conversation shows in the trend, and the CSV matches the page (AC-2, AC-10)', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const page = await staff(browser, OWNER);
  const visitorContext = await browser.newContext();
  try {
    await page.goto('/insights');
    await page.getByRole('radio', { name: '7 days' }).click();
    await expect(page.getByRole('radio', { name: '7 days' })).toBeChecked();
    await loaded(page);
    await expect(page.getByTestId('insights-trend')).toBeVisible();
    const before = await widgetTotal(page);

    const visitor = await visitorContext.newPage();
    await openShadowRoots(visitor);
    await visitor.goto(WIDGET_HOST);
    await visitor.getByRole('button', { name: /^Chat with / }).click();
    const panel = visitor.getByRole('dialog');
    await panel.getByRole('button', { name: 'Chat options' }).click();
    await panel.getByRole('menuitem', { name: 'Talk to a person' }).click();

    // Insights doesn't poll: reload until the new conversation is counted.
    await expect
      .poll(
        async () => {
          await page.reload();
          await loaded(page);
          return widgetTotal(page);
        },
        { timeout: 30_000 },
      )
      .toBe(before + 1);

    // Each chart has a text summary and the table alternative.
    await expect(
      page.getByRole('img', { name: new RegExp(`^Website chat: ${before + 1} conversation`) }),
    ).toBeVisible();
    await page.getByText('Show as table').click();
    await expect(page.getByTestId('insights-trend').getByRole('table')).toBeVisible();

    const total = await tileValue(page, 'Conversations');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download CSV' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(
      /^insights-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    const csv = (await readFile((await file.path())!, 'utf8')).replace(/^\uFEFF/, '');
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('section,metric,dimension,period_start,value');
    expect(lines).toContain(`trend,total,all,,${total}`);
  } finally {
    await visitorContext.close();
    await page.context().close();
  }
});

test('the Owner view passes axe at both widths (AC-11)', async ({ browser }) => {
  const page = await staff(browser, OWNER);
  try {
    await page.goto('/insights');
    await expect(page.getByTestId('insights-tiles')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Top questions' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Unanswered topics' })).toBeVisible();
    await axeBothWidths(page);
  } finally {
    await page.context().close();
  }
});

test('the Agent sees own stats without top questions, unanswered, conversion or feedback (AC-9, AC-11)', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const page = await staff(browser, AGENT);
  const visitorContext = await browser.newContext();
  try {
    // Mei Ling replies in a new conversation, so her own figures aren't empty.
    const visitor = await visitorContext.newPage();
    await openShadowRoots(visitor);
    await visitor.goto(WIDGET_HOST);
    await visitor.getByRole('button', { name: /^Chat with / }).click();
    const panel = visitor.getByRole('dialog');
    const created = visitor.waitForResponse(
      (r) => r.url().endsWith('/widget/v1/conversations') && r.request().method() === 'POST',
    );
    await panel.getByLabel('Message').fill('do you bake birthday cakes?');
    await panel.getByRole('button', { name: 'Send' }).click();
    const { conversationId } = (await (await created).json()) as { conversationId: string };
    await page.goto(`/inbox/${conversationId}`);
    const dock = page.getByTestId('thread-dock');
    await expect(dock).toHaveAttribute('data-mode', 'ai');
    await dock.getByRole('button', { name: 'Take over' }).click();
    await expect(dock).toHaveAttribute('data-mode', 'mine');
    await page.getByLabel('Reply to visitor').fill('Yes, order two days ahead.');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(panel.locator('[data-author="staff"]').last()).toContainText('two days ahead', {
      timeout: 15_000,
    });

    await page.goto('/insights');
    await expect(tiles(page).getByText('Conversations you replied in')).toBeVisible();
    await expect(tiles(page).getByText('Your reply time')).toBeVisible();
    await expect(tiles(page).getByText('Became leads')).toHaveCount(0);
    await expect(tiles(page).getByText('AI reply time')).toHaveCount(0);
    await expect(page.getByTestId('insights-top')).toHaveCount(0);
    await expect(page.getByTestId('insights-unanswered')).toHaveCount(0);
    await expect(page.getByTestId('insights-conversion')).toHaveCount(0);
    await expect(page.getByTestId('insights-feedback')).toHaveCount(0);
    await expect(page.getByTestId('insights-times')).toContainText('Your reply after escalation');
    expect(await tileValue(page, 'Conversations you replied in')).toBeGreaterThanOrEqual(1);
    await axeBothWidths(page);
  } finally {
    await visitorContext.close();
    await page.context().close();
  }
});
