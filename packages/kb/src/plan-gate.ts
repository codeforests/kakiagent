import type { Tx } from '@kaki/db';

/**
 * The plan's limits as kb sees them (DSH-04; FEAT-067 §5.1). kb sits below `@kaki/tenancy`,
 * which owns the limits, so the caller passes tenancy's `planGate` (the api does). `room` is
 * what is left under the effective limit (null = unlimited, never negative); `assertRoom`
 * throws the plan's limit error when `adding` more would pass it.
 */
export type GatedMetric = 'pages' | 'files';
export interface PlanGate {
  room(tx: Tx, tenantId: string, metric: GatedMetric): Promise<number | null>;
  assertRoom(tx: Tx, tenantId: string, metric: GatedMetric, adding: number): Promise<void>;
}
