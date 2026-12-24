import { OPS_PAGE_SIZE, OpsAlert, type OpsAlertList, type OpsAlertQuery } from '@kaki/contracts';
import { sql, type ZoneDb } from '@kaki/db';
import { operatorAudit } from '@kaki/identity/operators';
import { TenantNotFoundError } from './errors.js';
import type { OperatorActor } from './tenant-tx.js';

/**
 * Operator alerts (GOV-13, UC-34; FEAT-071 §5.5): spend spikes and abuse flags across tenants,
 * on the operator zone (SELECT on `operator_alerts`, UPDATE of the acknowledgement only).
 * Tenant names come from `ops_tenant_names()`; a purged tenant shows its ID.
 */

type SQL = ReturnType<typeof sql>;
type Row = {
  id: string;
  kind: OpsAlert['kind'];
  target_tenant_id: string;
  detail: Record<string, unknown>;
  raised_at: Date | string;
  acknowledged_at: Date | string | null;
  acknowledged_by: string | null;
  acknowledged_by_name: string | null;
};

export class AlertNotFoundError extends TenantNotFoundError {
  override name = 'AlertNotFoundError';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (d: Date | string) => new Date(d).toISOString();

/** Keyset cursor `<raisedAt ISO>|<id>`, base64url. */
function encodeCursor(r: Row): string {
  return Buffer.from(`${iso(r.raised_at)}|${r.id}`).toString('base64url');
}
function decodeCursor(c: string): { at: string; id: string } | null {
  const [at, id] = Buffer.from(c, 'base64url').toString('utf8').split('|');
  if (!at || !id || !UUID_RE.test(id) || Number.isNaN(Date.parse(at))) return null;
  return { at, id };
}

const SELECT = sql`select a.id, a.kind, a.target_tenant_id, a.detail, a.raised_at,
                          a.acknowledged_at, a.acknowledged_by, o.display_name as acknowledged_by_name
                     from operator_alerts a left join operators o on o.id = a.acknowledged_by`;

async function namesOf(opDb: ZoneDb, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!ids.length) return names;
  const res = await opDb.db.execute<{ id: string; name: string }>(
    sql`select id, name from ops_tenant_names(${`{${[...new Set(ids)].join(',')}}`}::uuid[])`,
  );
  for (const r of res.rows) names.set(r.id, r.name);
  return names;
}

function toAlert(r: Row, names: Map<string, string>): OpsAlert {
  return OpsAlert.parse({
    id: r.id,
    kind: r.kind,
    tenant: { id: r.target_tenant_id, name: names.get(r.target_tenant_id) ?? r.target_tenant_id },
    raisedAt: iso(r.raised_at),
    detail: { ...r.detail, kind: r.kind },
    acknowledged:
      r.acknowledged_at && r.acknowledged_by
        ? {
            at: iso(r.acknowledged_at),
            by: { id: r.acknowledged_by, name: r.acknowledged_by_name ?? r.acknowledged_by },
          }
        : null,
  });
}

/** §3 `GET /ops/v1/alerts`: 50 a page, newest first, keyset on `(raised_at, id)`. */
export async function listAlerts(opDb: ZoneDb, q: OpsAlertQuery): Promise<OpsAlertList> {
  const where: SQL[] = [sql`true`];
  if (q.state === 'open') where.push(sql`a.acknowledged_at is null`);
  if (q.state === 'acknowledged') where.push(sql`a.acknowledged_at is not null`);
  if (q.kind) where.push(sql`a.kind = ${q.kind}`);
  if (q.tenant) where.push(sql`a.target_tenant_id = ${q.tenant}`);
  if (q.cursor) {
    const c = decodeCursor(q.cursor);
    if (!c) return { alerts: [], nextCursor: null, openCount: await openCount(opDb) };
    where.push(sql`(a.raised_at, a.id) < (${c.at}::timestamptz, ${c.id}::uuid)`);
  }
  const { rows } = await opDb.db.execute<Row>(
    sql`${SELECT} where ${sql.join(where, sql` and `)}
        order by a.raised_at desc, a.id desc
        limit ${OPS_PAGE_SIZE + 1}`,
  );
  const page = rows.slice(0, OPS_PAGE_SIZE);
  const names = await namesOf(
    opDb,
    page.map((r) => r.target_tenant_id),
  );
  return {
    alerts: page.map((r) => toAlert(r, names)),
    nextCursor: rows.length > OPS_PAGE_SIZE ? encodeCursor(page[page.length - 1]!) : null,
    openCount: await openCount(opDb),
  };
}

async function openCount(opDb: ZoneDb): Promise<number> {
  const { rows } = await opDb.db.execute<{ n: number }>(
    sql`select count(*)::int as n from operator_alerts where acknowledged_at is null`,
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * §3 `POST /ops/v1/alerts/:id/acknowledge` (D7): sets the acknowledgement once and writes the
 * `alert.acknowledged` operator audit entry in the same transaction; an acknowledged alert comes
 * back as it is. `AlertNotFoundError` for an unknown ID.
 */
export async function acknowledgeAlert(
  opDb: ZoneDb,
  id: string,
  actor: OperatorActor,
): Promise<OpsAlert> {
  if (!UUID_RE.test(id)) throw new AlertNotFoundError();
  const row = await opDb.db.transaction(async (tx) => {
    const updated = await tx.execute<{ id: string; kind: string; target_tenant_id: string }>(
      sql`update operator_alerts set acknowledged_at = now(), acknowledged_by = ${actor.operatorId}
           where id = ${id} and acknowledged_at is null
           returning id, kind, target_tenant_id`,
    );
    const u = updated.rows[0];
    if (u)
      await operatorAudit(tx, {
        actor: 'operator',
        operatorId: actor.operatorId,
        action: 'alert.acknowledged',
        tenantId: u.target_tenant_id,
        detail: { alertId: u.id, kind: u.kind },
        ip: actor.ip,
      });
    const { rows } = await tx.execute<Row>(sql`${SELECT} where a.id = ${id}`);
    return rows[0] ?? null;
  });
  if (!row) throw new AlertNotFoundError();
  return toAlert(row, await namesOf(opDb, [row.target_tenant_id]));
}
