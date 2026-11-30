/** Ages seeded rows past the retention periods (FEAT-059 T2, T3), through the owner connection. */
import type pg from 'pg';

/** Moves a tenant's chats, leads and contacts (or only the listed ones) `months` into the past. */
export async function ageTenant(
  owner: pg.Client,
  t: string,
  months: number,
  only?: { conversations?: string[]; leads?: string[]; contacts?: string[] },
): Promise<void> {
  const ago = `now() - make_interval(months => ${Number(months)})`;
  const pick = (ids: string[] | undefined) => (ids ? `and id = any($2)` : '');
  const args = (ids: string[] | undefined) => (ids ? [t, ids] : [t]);
  // With `only`, a kind it doesn't name is left alone.
  if (only) for (const k of ['conversations', 'leads', 'contacts'] as const) only[k] ??= [];
  await owner.query(
    `update conversations set last_message_at = ${ago} where tenant_id = $1 ${pick(only?.conversations)}`,
    args(only?.conversations),
  );
  await owner.query(
    `update leads set created_at = ${ago}, updated_at = ${ago}, status_changed_at = null
     where tenant_id = $1 ${pick(only?.leads)}`,
    args(only?.leads),
  );
  await owner.query(
    `update contacts set created_at = ${ago}, updated_at = ${ago} where tenant_id = $1 ${pick(only?.contacts)}`,
    args(only?.contacts),
  );
}
