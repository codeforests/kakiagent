import { sql, type ZoneDb } from '@kaki/db';

/**
 * One spend sweep (GOV-13; FEAT-071 §5.4, D4), in the outbox zone: `ops_spend_sweep()` raises
 * a `spend_spike` operator alert for each tenant whose spend today (SGT) is over 3 × its daily
 * average of the previous 30 days (at least US$1; US$5 for tenants under 7 days), once per
 * tenant per day. Returns the number of new alerts.
 */
export async function sweepSpend(zdb: ZoneDb, now: Date = new Date()): Promise<number> {
  const { rows } = await zdb.db.execute<{ n: number }>(
    sql`select ops_spend_sweep(${now.toISOString()}::timestamptz) as n`,
  );
  return Number(rows[0]?.n ?? 0);
}
