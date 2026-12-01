import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FILTERS,
  filtersFromSearch,
  filtersToSearch,
  isFiltered,
  rangeText,
  toParams,
  withFilter,
} from './filters.ts';

describe('tenant filters ↔ query string', () => {
  it('round-trips every filter', () => {
    const f = {
      q: 'bakery',
      plan: 'trial' as const,
      state: 'suspended' as const,
      health: 'degraded' as const,
      overFairUse: true,
      sort: 'spend' as const,
      page: 3,
    };
    const s = filtersToSearch(f);
    expect(s.toString()).toBe(
      'q=bakery&plan=trial&state=suspended&health=degraded&overFairUse=true&sort=spend&page=3',
    );
    expect(filtersFromSearch(s)).toEqual(f);
  });
  it('leaves defaults out and ignores unknown values', () => {
    expect(filtersToSearch(DEFAULT_FILTERS).toString()).toBe('');
    expect(
      filtersFromSearch(new URLSearchParams('plan=gold&state=x&sort=y&page=-2&overFairUse=1')),
    ).toEqual(DEFAULT_FILTERS);
  });
  it('resets the page when a filter changes', () => {
    const f = { ...DEFAULT_FILTERS, page: 4 };
    expect(withFilter(f, { plan: 'pro' }).page).toBe(1);
    expect(withFilter(f, { page: 5 }).page).toBe(5);
  });
  it('knows when the list is narrowed and builds API params', () => {
    expect(isFiltered(DEFAULT_FILTERS)).toBe(false);
    expect(isFiltered({ ...DEFAULT_FILTERS, sort: 'spend' })).toBe(false);
    expect(isFiltered({ ...DEFAULT_FILTERS, overFairUse: true })).toBe(true);
    expect(toParams({ ...DEFAULT_FILTERS, q: ' x ', page: 2 })).toEqual({ q: 'x', page: '2' });
  });
  it('words the page range', () => {
    expect(rangeText(1, 50, 132)).toBe('1–50 of 132');
    expect(rangeText(3, 50, 132)).toBe('101–132 of 132');
    expect(rangeText(1, 50, 0)).toBe('0 of 0');
  });
});

describe('state filter (FEAT-010)', () => {
  it('keeps deleting', () => {
    expect(filtersFromSearch(new URLSearchParams('state=deleting')).state).toBe('deleting');
  });
});
