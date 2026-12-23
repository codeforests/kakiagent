import { describe, expect, it } from 'vitest';
import type { PlanView } from '@kaki/contracts';
import { ApiError } from './api.ts';
import {
  COMPARE_ROWS,
  keepTotals,
  limitPromptText,
  limitReached,
  overLimitOf,
  overOf,
  overText,
  pagesShort,
  pausedMaps,
  periodText,
  planBanner,
  planErrorText,
  planLimitOf,
  totalsText,
} from './plan.ts';

const now = new Date('2026-12-23T02:00:00Z');
const day = 86_400_000;
const iso = (ms: number) => new Date(now.getTime() + ms).toISOString();

const view = (over: Partial<PlanView> = {}): PlanView => ({
  plan: 'starter',
  state: 'assigned',
  trialEndsAt: null,
  limits: { channels: 1, pages: 100, files: 50 },
  features: { proactiveGreetings: false, webhooks: false, prioritySupport: false },
  usage: {
    conversations: { used: 10, limit: 1000 },
    pages: { used: 90, limit: 100 },
    files: { used: 50, limit: 50 },
    channels: { used: 0, limit: 1 },
  },
  periodStart: '2026-11-30T16:00:00.000Z',
  pending: null,
  paused: { sources: [], channels: [] },
  contact: null,
  canChoose: true,
  ...over,
});

describe('upgrade prompt (FEAT-067 ui-design PlanLimitPrompt)', () => {
  it('reads a plan_limit 409 and ignores other errors', () => {
    const err = new ApiError(409, 'plan_limit', 'limit', {
      metric: 'files',
      limit: 50,
      used: 50,
      plan: 'starter',
    });
    expect(planLimitOf(err)).toEqual({
      error: 'plan_limit',
      metric: 'files',
      limit: 50,
      used: 50,
      plan: 'starter',
    });
    expect(planLimitOf(new ApiError(409, 'source_exists', 'x'))).toBeNull();
    expect(planLimitOf(new Error('x'))).toBeNull();
  });

  it('words each metric, with thousands separators', () => {
    expect(limitPromptText({ metric: 'files', limit: 1000, used: 1000, plan: 'pro' })).toBe(
      "Your Pro plan includes 1,000 files, and you've used them all.",
    );
    expect(limitPromptText({ metric: 'pages', limit: 100, used: 100, plan: 'starter' })).toBe(
      "Your Starter plan includes 100 website pages, and you've used them all.",
    );
    expect(limitPromptText({ metric: 'pages', limit: 100, used: 90, plan: 'starter' })).toBe(
      'Only 10 pages left on your Starter plan; this website will be read up to 10 pages.',
    );
    expect(limitPromptText({ metric: 'channels', limit: 1, used: 1, plan: 'starter' })).toMatch(
      /^Your Starter plan includes 1 channel besides your website chat\./,
    );
  });

  it('prompts before the action only at the limit, and for short pages', () => {
    expect(limitReached(view(), 'files')).toEqual({
      metric: 'files',
      used: 50,
      limit: 50,
      plan: 'starter',
    });
    expect(limitReached(view(), 'pages')).toBeNull();
    expect(limitReached(undefined, 'files')).toBeNull();
    expect(pagesShort(view(), 500)?.metric).toBe('pages');
    expect(pagesShort(view(), 10)).toBeNull();
    expect(pagesShort(view(), null)).toBeNull();
  });
});

describe('downgrade chooser totals (SCR-APP-046 card 4)', () => {
  const preview = {
    sources: [
      { id: 'w1', kind: 'website', name: 'a', pages: 80, factsCount: 5, createdAt: '', keep: true },
      {
        id: 'w2',
        kind: 'website',
        name: 'b',
        pages: 40,
        factsCount: 1,
        createdAt: '',
        keep: false,
      },
      { id: 'f1', kind: 'file', name: 'c', pages: 3, factsCount: 2, createdAt: '', keep: true },
      { id: 'c1', kind: 'chat', name: 'd', pages: 0, factsCount: 0, createdAt: '', keep: true },
    ],
    channels: [
      { id: 'ch1', kind: 'telegram', state: 'live' as const, keep: true },
      { id: 'ch2', kind: 'email', state: 'live' as const, keep: false },
      { id: 'ch3', kind: 'whatsapp', state: 'offline' as const, keep: false },
    ],
  };
  const limits = { channels: 1, pages: 100, files: 50 };

  it('counts pages from websites, files from file kinds and live channels only', () => {
    const t = keepTotals(preview, new Set(['w1', 'f1', 'c1']), new Set(['ch1', 'ch3']));
    expect(t).toEqual({ pages: 80, files: 2, channels: 1 });
    expect(overOf(t, limits)).toBeNull();
    expect(totalsText(t, limits)).toBe(
      'Keeping 80 of 100 pages · 2 of 50 files · 1 of 1 other channels',
    );
    expect(totalsText(t, { ...limits, channels: null })).toMatch(/· 1 other channels$/);
  });

  it('names the first metric over the new limits', () => {
    const t = keepTotals(preview, new Set(['w1', 'w2']), new Set(['ch1', 'ch2']));
    const over = overOf(t, limits)!;
    expect(over).toEqual({ metric: 'pages', n: 120, limit: 100 });
    expect(overText(over)).toBe('Too many kept: pages 120 of 100.');
    expect(overText(overOf({ pages: 0, files: 0, channels: 2 }, limits)!)).toBe(
      'Too many kept: other channels 2 of 1.',
    );
  });

  it('reads the over_limit 422', () => {
    const err = new ApiError(422, 'over_limit', 'x', { metric: 'files', limit: 50, keep: 51 });
    expect(overLimitOf(err)).toEqual({ metric: 'files', n: 51, limit: 50 });
    expect(overLimitOf(new ApiError(409, 'state_changed', 'x'))).toBeNull();
  });
});

describe('banner 2 (Trial / plan limit)', () => {
  const base = {
    tier: 'growth' as const,
    state: 'trial' as const,
    trialEndsAt: null,
    pending: null,
  };

  it('puts a pending downgrade first, with the Owner asked to choose', () => {
    const plan = {
      ...base,
      state: 'assigned' as const,
      pending: { to: 'starter' as const, effectiveAt: '2026-12-30T04:00:00Z' },
    };
    expect(planBanner(plan, true, now)).toMatchObject({
      kind: 'pending',
      tone: 'warning',
      text: 'Your plan changes to Starter on 30 Dec 2026. Choose what stays on.',
      action: 'Choose',
      dismissible: false,
    });
    expect(planBanner(plan, false, now)).toMatchObject({
      text: 'Your plan changes to Starter on 30 Dec 2026.',
      action: 'See plan',
    });
  });

  it('shows trial ending only in the last 3 days, and trial ended', () => {
    expect(planBanner({ ...base, trialEndsAt: iso(4 * day) }, true, now)).toBeNull();
    expect(planBanner({ ...base, trialEndsAt: iso(2 * day) }, true, now)).toMatchObject({
      kind: 'ending',
      tone: 'info',
      dismissible: true,
      text: "Your trial ends on 25 Dec 2026. You'll stay on Growth until we set your plan.",
    });
    expect(planBanner({ ...base, state: 'trial_ended' }, true, now)?.text).toBe(
      "Your trial has ended. You're on Growth until we set your plan.",
    );
    expect(planBanner({ ...base, state: 'assigned' }, true, now)).toBeNull();
    expect(planBanner(null, true, now)).toBeNull();
  });
});

describe('plan page helpers', () => {
  it('maps paused items for the chips', () => {
    const m = pausedMaps(
      view({
        paused: {
          sources: [{ id: 's1', kind: 'website', name: 'x', pages: 1, pausedAt: iso(0) }],
          channels: [{ id: 'c1', kind: 'email', pausedAt: iso(0) }],
        },
      }),
    );
    expect(m.sources.has('s1')).toBe(true);
    expect(m.channels.has('c1')).toBe(true);
    expect(pausedMaps(undefined).sources.size).toBe(0);
  });

  it('compares the three plans from the catalogue', () => {
    const row = (label: string) => COMPARE_ROWS.find((r) => r.label === label)!;
    expect(row('Other channels').cell('starter')).toBe('1');
    expect(row('Other channels').cell('growth')).toBe('All');
    expect(row('Files').cell('pro')).toBe('1,000');
    expect(row('Outbound webhooks').cell('growth')).toBe(false);
    expect(row('Priority support').cell('pro')).toBe(true);
  });

  it('formats the period and the action errors', () => {
    expect(periodText('2026-11-30T16:00:00.000Z')).toBe('1 Dec');
    expect(planErrorText(new ApiError(409, 'state_changed', 'x'))).toMatch(/someone else/);
    expect(planErrorText(new Error('x'))).toMatch(/connection/);
  });
});

describe('Meter levels (@kaki/ui, FEAT-067 ui-design)', () => {
  it('warns from 80 %, reaches the limit at 100 % and passes fair use only above it', async () => {
    const { meterLevel } = await import('@kaki/ui');
    expect(meterLevel(79, 100)).toBe('ok');
    expect(meterLevel(80, 100)).toBe('warning');
    expect(meterLevel(100, 100)).toBe('at-limit');
    expect(meterLevel(101, 100)).toBe('over');
    expect(meterLevel(1000, 1000, true)).toBe('warning');
    expect(meterLevel(1001, 1000, true)).toBe('over');
  });
});
