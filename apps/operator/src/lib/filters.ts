import { OPS_TENANT_SORTS, PLAN_TIERS, type OpsTenantSort } from '@kaki/contracts';
import type { TenantListParams } from './api.ts';

/**
 * The tenant list's filters, held in the URL query (ui-design SCR-OPS-002) so Back and
 * reload keep them. The keys are the API's (`OpsTenantQuery`), defaults left out.
 */
export interface TenantFilters {
  q: string;
  plan: '' | 'trial' | (typeof PLAN_TIERS)[number];
  state: '' | 'active' | 'suspended' | 'deleting';
  health: '' | 'degraded';
  overFairUse: boolean;
  sort: OpsTenantSort;
  page: number;
}

export const DEFAULT_FILTERS: TenantFilters = {
  q: '',
  plan: '',
  state: '',
  health: '',
  overFairUse: false,
  sort: 'name',
  page: 1,
};

const oneOf = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T =>
  v !== null && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;

export function filtersFromSearch(search: URLSearchParams): TenantFilters {
  const page = Number(search.get('page'));
  return {
    q: (search.get('q') ?? '').slice(0, 100),
    plan: oneOf(search.get('plan'), ['', 'trial', ...PLAN_TIERS] as const, ''),
    state: oneOf(search.get('state'), ['', 'active', 'suspended', 'deleting'] as const, ''),
    health: oneOf(search.get('health'), ['', 'degraded'] as const, ''),
    overFairUse: search.get('overFairUse') === 'true',
    sort: oneOf(search.get('sort'), OPS_TENANT_SORTS, 'name'),
    page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
  };
}

export function filtersToSearch(f: TenantFilters): URLSearchParams {
  const s = new URLSearchParams();
  if (f.q.trim()) s.set('q', f.q.trim());
  if (f.plan) s.set('plan', f.plan);
  if (f.state) s.set('state', f.state);
  if (f.health) s.set('health', f.health);
  if (f.overFairUse) s.set('overFairUse', 'true');
  if (f.sort !== 'name') s.set('sort', f.sort);
  if (f.page > 1) s.set('page', String(f.page));
  return s;
}

/** Changing any filter but the page goes back to page 1. */
export function withFilter(f: TenantFilters, patch: Partial<TenantFilters>): TenantFilters {
  return { ...f, ...patch, page: 'page' in patch ? (patch.page ?? 1) : 1 };
}

/** Whether anything narrows the list (for the filtered-empty state). */
export const isFiltered = (f: TenantFilters) =>
  Boolean(f.q.trim() || f.plan || f.state || f.health || f.overFairUse);

/** The API params for the filters. */
export function toParams(f: TenantFilters): TenantListParams {
  return Object.fromEntries(filtersToSearch(f)) as TenantListParams;
}

/** "1–50 of 132". */
export function rangeText(page: number, pageSize: number, total: number) {
  if (total === 0) return '0 of 0';
  const first = (page - 1) * pageSize + 1;
  return `${first}–${Math.min(page * pageSize, total)} of ${total.toLocaleString('en-SG')}`;
}
