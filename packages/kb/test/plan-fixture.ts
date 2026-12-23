import { sql, type Tx } from '@kaki/db';
import type { GatedMetric, PlanGate } from '../src/index.js';

/** Stands in for tenancy's limit error, which kb can't import (FEAT-067 §5.1). */
export class TestPlanLimitError extends Error {
  constructor(
    readonly metric: GatedMetric,
    readonly limit: number,
    readonly used: number,
  ) {
    super(`plan limit: ${metric}`);
  }
}

/**
 * A plan gate for kb's tests with fixed limits (null = unlimited), counting usage through
 * the same `plan_usage_of()` tenancy's gate uses. Default: Starter's 100 pages and 50 files,
 * the old `CRAWL_PAGE_LIMIT`/`FILE_LIMIT` defaults.
 */
export function testPlan(limits: Partial<Record<GatedMetric, number | null>> = {}): PlanGate {
  const cap = { pages: 100, files: 50, ...limits };
  const used = async (tx: Tx, tenantId: string, metric: GatedMetric) => {
    const { rows } = await tx.execute<{ used: number }>(
      sql`select used from plan_usage_of(${tenantId}) where metric = ${metric}`,
    );
    return Number(rows[0]?.used ?? 0);
  };
  return {
    async room(tx, tenantId, metric) {
      const l = cap[metric];
      return l === null ? null : Math.max(0, l - (await used(tx, tenantId, metric)));
    },
    async assertRoom(tx, tenantId, metric, adding) {
      const l = cap[metric];
      if (l === null) return;
      const u = await used(tx, tenantId, metric);
      if (u + adding > l) throw new TestPlanLimitError(metric, l, u);
    },
  };
}

/** No limits, for tests about something else. */
export const unlimitedPlan = testPlan({ pages: null, files: null });
