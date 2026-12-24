import {
  INCIDENT_NOTICE_HOURS,
  OPS_PAGE_SIZE,
  OpsIncident,
  type IncidentNoticeKind,
  type IncidentStatus,
  type OpsIncidentCreate,
  type OpsIncidentList,
  type OpsIncidentNoticePreview,
  type OpsIncidentQuery,
  type OpsIncidentStatusBody,
  type OpsIncidentSummary,
  type OpsIncidentTenantBody,
  type OpsIncidentUpdate,
} from '@kaki/contracts';
import { sql, type Tx, type ZoneDb } from '@kaki/db';
import { renderIncidentNotice } from '@kaki/governance';
import { operatorAudit } from '@kaki/identity/operators';
import { piiMask } from '@kaki/platform';
import type { OperatorActor } from './tenant-tx.js';

/**
 * The security incident register (GOV-10, UC-38; FEAT-072 §5.1). Platform tables on the
 * operator zone. Each write is one transaction: the change, an `incident_events` row and the
 * operator audit entry (ids and codes only). Operator text goes through `piiMask` first (D6).
 * Every dated step takes an explicit `now`.
 */

export const INCIDENT_ERROR_CODES = [
  'not_found',
  'bad_request',
  'wrong_state',
  'stale',
  'incident_closed',
  'tenants_pending',
  'tenants_affected',
  'notice_sent',
  'notice_pending',
  'no_initial',
  'not_affected',
  'tenant_not_found',
  'no_support_email',
] as const;
export type IncidentErrorCode = (typeof INCIDENT_ERROR_CODES)[number];

/** A refused register change; the API sends `code` with its `OPS_ERRORS` status. */
export class IncidentError extends Error {
  override name = 'IncidentError';
  constructor(readonly code: IncidentErrorCode) {
    super(code);
  }
}

type SQL = ReturnType<typeof sql>;
type Ts = Date | string;
const iso = (d: Ts) => new Date(d).toISOString();
const isoOrNull = (d: Ts | null) => (d === null ? null : iso(d));
const DAY_MS = INCIDENT_NOTICE_HOURS * 3_600_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mask = (s: string) => piiMask(s);
const maskOrNull = (s: string | null | undefined) => (s == null ? null : piiMask(s));
/** Status order; status moves only forward (D5). */
const ORDER: IncidentStatus[] = ['suspected', 'assessing', 'confirmed', 'closed'];

interface IncidentRow extends Record<string, unknown> {
  id: string;
  ref: string;
  title: string;
  status: IncidentStatus;
  outcome: 'breach' | 'not_breach' | null;
  source: OpsIncident['source'];
  detected_at: Ts;
  occurred_from: Ts | null;
  occurred_to: Ts | null;
  summary: string;
  cause: string | null;
  data_categories: OpsIncident['dataCategories'];
  harm: string | null;
  containment: string | null;
  tenant_steps: string | null;
  closed_note: string | null;
  version: number;
}

interface SummaryRow extends Record<string, unknown> {
  id: string;
  ref: string;
  title: string;
  status: IncidentStatus;
  outcome: 'breach' | 'not_breach' | null;
  detected_at: Ts;
  total: number;
  affected: number;
  notified: number;
  overdue: number;
  next_due: Ts | null;
}

/** Per-incident tenant counts and the next due time, as of `now` (§3 `OpsIncidentSummary`). */
const COUNTS = (now: Date) => sql`
  count(t.target_tenant_id)::int as total,
  count(*) filter (where t.state = 'affected')::int as affected,
  count(*) filter (where t.state = 'affected' and t.sent)::int as notified,
  count(*) filter (where t.state = 'affected' and not t.sent
                     and t.confirmed_at + interval '24 hours' < ${now.toISOString()}::timestamptz)::int as overdue,
  min(t.confirmed_at + interval '24 hours') filter (where t.state = 'affected' and not t.sent) as next_due`;
const TENANTS_OF = sql`
  left join lateral (
    select it.target_tenant_id, it.state, it.confirmed_at,
           exists (select 1 from incident_notices n
                    where n.incident_id = it.incident_id and n.target_tenant_id = it.target_tenant_id
                      and n.sent_at is not null) as sent
      from incident_tenants it where it.incident_id = i.id) t on true`;

function toSummary(r: SummaryRow): OpsIncidentSummary {
  return {
    id: r.id,
    ref: r.ref,
    title: r.title,
    status: r.status,
    outcome: r.outcome,
    detectedAt: iso(r.detected_at),
    tenants: {
      total: Number(r.total),
      affected: Number(r.affected),
      notified: Number(r.notified),
      overdue: Number(r.overdue),
    },
    nextDueAt: isoOrNull(r.next_due),
  };
}

function decodeCursor(c: string): number | null {
  const m = /^o:(\d{1,7})$/.exec(Buffer.from(c, 'base64url').toString('utf8'));
  return m ? Number(m[1]) : null;
}
const encodeCursor = (offset: number) => Buffer.from(`o:${offset}`).toString('base64url');

/**
 * §3 `GET /ops/v1/incidents`: open incidents first by the next due time, then newest detected;
 * 50 a page (offset cursor: the register is small and the order moves with time).
 */
export async function listIncidents(
  opDb: ZoneDb,
  q: OpsIncidentQuery,
  now: Date,
): Promise<OpsIncidentList> {
  const where: SQL[] = [sql`true`];
  if (q.status === 'open') where.push(sql`i.status <> 'closed'`);
  if (q.status === 'closed') where.push(sql`i.status = 'closed'`);
  const offset = q.cursor ? decodeCursor(q.cursor) : 0;
  if (offset === null) return { incidents: [], nextCursor: null, openCount: await openCount(opDb) };
  const { rows } = await opDb.db.execute<SummaryRow>(
    sql`select i.id, i.ref, i.title, i.status, i.outcome, i.detected_at, ${COUNTS(now)}
          from incidents i ${TENANTS_OF}
         where ${sql.join(where, sql` and `)}
         group by i.id
         order by (i.status = 'closed'), next_due asc nulls last, i.detected_at desc, i.id
         limit ${OPS_PAGE_SIZE + 1} offset ${offset}`,
  );
  const page = rows.slice(0, OPS_PAGE_SIZE);
  return {
    incidents: page.map(toSummary),
    nextCursor: rows.length > OPS_PAGE_SIZE ? encodeCursor(offset + OPS_PAGE_SIZE) : null,
    openCount: await openCount(opDb),
  };
}

async function openCount(opDb: ZoneDb): Promise<number> {
  const { rows } = await opDb.db.execute<{ n: number }>(
    sql`select count(*)::int as n from incidents where status <> 'closed'`,
  );
  return Number(rows[0]?.n ?? 0);
}

/** Tenant names via `ops_tenant_names()`; a purged tenant shows its ID. */
async function namesOf(tx: Tx | ZoneDb['db'], ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const unique = [...new Set(ids)];
  if (!unique.length) return names;
  const res = await tx.execute<{ id: string; name: string }>(
    sql`select id, name from ops_tenant_names(${`{${unique.join(',')}}`}::uuid[])`,
  );
  for (const r of res.rows) names.set(r.id, r.name);
  return names;
}

/** §3 `GET /ops/v1/incidents/:id`: the incident, its tenants with notices, and the timeline. */
export async function getIncident(
  db: Tx | ZoneDb['db'],
  id: string,
  now: Date,
): Promise<OpsIncident> {
  if (!UUID_RE.test(id)) throw new IncidentError('not_found');
  const inc = await db.execute<IncidentRow & SummaryRow>(
    sql`select i.*, ${COUNTS(now)} from incidents i ${TENANTS_OF} where i.id = ${id} group by i.id`,
  );
  const r = inc.rows[0];
  if (!r) throw new IncidentError('not_found');
  const tenants = await db.execute<{
    target_tenant_id: string;
    state: OpsIncident['tenants'][number]['state'];
    added_at: Ts;
    confirmed_at: Ts | null;
    individuals: number | null;
  }>(
    sql`select target_tenant_id, state, added_at, confirmed_at, individuals
          from incident_tenants where incident_id = ${id} order by added_at, target_tenant_id`,
  );
  const notices = await db.execute<{
    id: string;
    target_tenant_id: string;
    kind: 'initial' | 'update';
    queued_at: Ts;
    queued_by: string;
    queued_by_name: string;
    sent_at: Ts | null;
    recipients: number | null;
    attempts: number;
    failed_at: Ts | null;
  }>(
    sql`select n.id, n.target_tenant_id, n.kind, n.queued_at, n.queued_by,
               o.display_name as queued_by_name, n.sent_at, n.recipients, n.attempts, n.failed_at
          from incident_notices n join operators o on o.id = n.queued_by
         where n.incident_id = ${id} order by n.queued_at, n.id`,
  );
  const events = await db.execute<{
    id: string;
    at: Ts;
    kind: OpsIncident['events'][number]['kind'];
    operator_id: string | null;
    operator_name: string | null;
    target_tenant_id: string | null;
    note: string | null;
  }>(
    sql`select e.id, e.at, e.kind, e.operator_id, o.display_name as operator_name,
               e.target_tenant_id, e.note
          from incident_events e left join operators o on o.id = e.operator_id
         where e.incident_id = ${id} order by e.at desc, e.id desc`,
  );
  const names = await namesOf(db, [
    ...tenants.rows.map((t) => t.target_tenant_id),
    ...events.rows.flatMap((e) => (e.target_tenant_id ? [e.target_tenant_id] : [])),
  ]);
  const ref = (tid: string) => ({ id: tid, name: names.get(tid) ?? tid });
  const nowMs = now.getTime();
  return OpsIncident.parse({
    ...toSummary(r),
    tenantCounts: toSummary(r).tenants,
    source: r.source,
    occurredFrom: isoOrNull(r.occurred_from),
    occurredTo: isoOrNull(r.occurred_to),
    summary: r.summary,
    cause: r.cause,
    dataCategories: r.data_categories,
    harm: r.harm,
    containment: r.containment,
    tenantSteps: r.tenant_steps,
    closedNote: r.closed_note,
    version: r.version,
    tenants: tenants.rows.map((t) => {
      const own = notices.rows.filter((n) => n.target_tenant_id === t.target_tenant_id);
      const dueMs = t.confirmed_at === null ? null : new Date(t.confirmed_at).getTime() + DAY_MS;
      const sent = own.some((n) => n.sent_at !== null);
      return {
        tenant: ref(t.target_tenant_id),
        state: t.state,
        addedAt: iso(t.added_at),
        confirmedAt: isoOrNull(t.confirmed_at),
        dueAt: dueMs === null ? null : new Date(dueMs).toISOString(),
        individuals: t.individuals,
        overdue: t.state === 'affected' && dueMs !== null && !sent && nowMs > dueMs,
        notices: own.map((n) => ({
          id: n.id,
          kind: n.kind,
          queuedAt: iso(n.queued_at),
          queuedBy: { id: n.queued_by, name: n.queued_by_name },
          sentAt: isoOrNull(n.sent_at),
          recipients: n.recipients,
          attempts: n.attempts,
          failedAt: isoOrNull(n.failed_at),
        })),
      };
    }),
    events: events.rows.map((e) => ({
      id: e.id,
      at: iso(e.at),
      kind: e.kind,
      operator: e.operator_id
        ? { id: e.operator_id, name: e.operator_name ?? e.operator_id }
        : null,
      tenant: e.target_tenant_id ? ref(e.target_tenant_id) : null,
      note: e.note,
    })),
  });
}

/** Locks the incident for a change; `not_found`, and `incident_closed` unless `allowClosed`. */
export async function lockIncident(
  tx: Tx,
  id: string,
  opts: { allowClosed?: boolean } = {},
): Promise<IncidentRow> {
  if (!UUID_RE.test(id)) throw new IncidentError('not_found');
  const { rows } = await tx.execute<IncidentRow>(
    sql`select * from incidents where id = ${id} for update`,
  );
  const r = rows[0];
  if (!r) throw new IncidentError('not_found');
  if (r.status === 'closed' && !opts.allowClosed) throw new IncidentError('incident_closed');
  return r;
}

export async function addEvent(
  tx: Tx,
  e: {
    incidentId: string;
    kind: OpsIncident['events'][number]['kind'];
    now: Date;
    operatorId?: string | null;
    tenantId?: string | null;
    noticeId?: string | null;
    note?: string | null;
  },
): Promise<void> {
  await tx.execute(
    sql`insert into incident_events (incident_id, at, kind, operator_id, target_tenant_id, notice_id, note)
        values (${e.incidentId}, ${e.now.toISOString()}, ${e.kind}, ${e.operatorId ?? null},
                ${e.tenantId ?? null}, ${e.noticeId ?? null}, ${maskOrNull(e.note)})`,
  );
}

const audit = (
  tx: Tx,
  actor: OperatorActor,
  action: Parameters<typeof operatorAudit>[1]['action'],
  inc: { id: string; ref: string },
  extra: Record<string, unknown> = {},
  tenantId?: string,
) =>
  operatorAudit(tx, {
    actor: 'operator',
    operatorId: actor.operatorId,
    action,
    ...(tenantId ? { tenantId } : {}),
    detail: { incidentId: inc.id, ref: inc.ref, ...extra },
    ip: actor.ip,
  });

/** §3 `POST /ops/v1/incidents` (AC-1): status `suspected`, the next ref in SGT-year order. */
export async function recordIncident(
  opDb: ZoneDb,
  body: OpsIncidentCreate,
  actor: OperatorActor,
  now: Date,
): Promise<OpsIncident> {
  if (Date.parse(body.detectedAt) > now.getTime()) throw new IncidentError('bad_request');
  return opDb.db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string; ref: string }>(
      sql`insert into incidents (ref, title, source, detected_at, summary, created_by, created_at, updated_at)
          values (incident_next_ref(${now.toISOString()}::timestamptz), ${mask(body.title)},
                  ${body.source}, ${body.detectedAt}, ${mask(body.summary)}, ${actor.operatorId},
                  ${now.toISOString()}, ${now.toISOString()})
          returning id, ref`,
    );
    const inc = rows[0]!;
    await addEvent(tx, { incidentId: inc.id, kind: 'recorded', now, operatorId: actor.operatorId });
    await audit(tx, actor, 'incident.recorded', inc);
    return getIncident(tx, inc.id, now);
  });
}

const COLUMNS = {
  title: 'title',
  source: 'source',
  detectedAt: 'detected_at',
  occurredFrom: 'occurred_from',
  occurredTo: 'occurred_to',
  summary: 'summary',
  cause: 'cause',
  dataCategories: 'data_categories',
  harm: 'harm',
  containment: 'containment',
  tenantSteps: 'tenant_steps',
} as const;
const TEXT_FIELDS = new Set(['title', 'summary', 'cause', 'harm', 'containment', 'tenantSteps']);

/** §3 `PATCH /ops/v1/incidents/:id` (AC-2): assessment fields, `stale` on a version mismatch. */
export async function updateIncident(
  opDb: ZoneDb,
  id: string,
  body: OpsIncidentUpdate,
  actor: OperatorActor,
  now: Date,
): Promise<OpsIncident> {
  return opDb.db.transaction(async (tx) => {
    const cur = await lockIncident(tx, id);
    if (cur.version !== body.version) throw new IncidentError('stale');
    if (body.detectedAt && Date.parse(body.detectedAt) > now.getTime())
      throw new IncidentError('bad_request');
    const from = body.occurredFrom !== undefined ? body.occurredFrom : cur.occurred_from;
    const to = body.occurredTo !== undefined ? body.occurredTo : cur.occurred_to;
    if (from && to && new Date(from).getTime() > new Date(to).getTime())
      throw new IncidentError('bad_request');
    const sets: SQL[] = [];
    for (const [key, column] of Object.entries(COLUMNS)) {
      const v = body[key as keyof typeof COLUMNS];
      if (v === undefined) continue;
      if (key === 'dataCategories') {
        const list = [...new Set(v as string[])];
        sets.push(sql`data_categories = ${`{${list.join(',')}}`}::text[]`);
      } else {
        const value = TEXT_FIELDS.has(key) && typeof v === 'string' ? mask(v) : v;
        sets.push(sql`${sql.identifier(column)} = ${value}`);
      }
    }
    await tx.execute(
      sql`update incidents set ${sql.join(
        [...sets, sql`version = version + 1`, sql`updated_at = ${now.toISOString()}`],
        sql`, `,
      )} where id = ${id}`,
    );
    await addEvent(tx, { incidentId: id, kind: 'updated', now, operatorId: actor.operatorId });
    await audit(tx, actor, 'incident.updated', cur);
    return getIncident(tx, id, now);
  });
}

async function tenantStates(tx: Tx, id: string) {
  const { rows } = await tx.execute<{ state: string; initial_sent: boolean }>(
    sql`select it.state,
               exists (select 1 from incident_notices n
                        where n.incident_id = it.incident_id and n.target_tenant_id = it.target_tenant_id
                          and n.kind = 'initial' and n.sent_at is not null) as initial_sent
          from incident_tenants it where it.incident_id = ${id}`,
  );
  return rows;
}

/**
 * §3 `POST /ops/v1/incidents/:id/status` (AC-8, D5): forward only. Closing as `breach` needs no
 * `possible` tenant and a sent initial notice for every affected one (`tenants_pending`); as
 * `not_breach`, no affected tenant (`tenants_affected`).
 */
export async function setIncidentStatus(
  opDb: ZoneDb,
  id: string,
  body: OpsIncidentStatusBody,
  actor: OperatorActor,
  now: Date,
): Promise<OpsIncident> {
  return opDb.db.transaction(async (tx) => {
    const cur = await lockIncident(tx, id);
    if (cur.version !== body.version) throw new IncidentError('stale');
    if (ORDER.indexOf(body.status) <= ORDER.indexOf(cur.status))
      throw new IncidentError('wrong_state');
    if (body.status === 'closed') {
      const states = await tenantStates(tx, id);
      if (body.outcome === 'breach') {
        if (
          states.some((t) => t.state === 'possible' || (t.state === 'affected' && !t.initial_sent))
        )
          throw new IncidentError('tenants_pending');
      } else if (states.some((t) => t.state === 'affected'))
        throw new IncidentError('tenants_affected');
      await tx.execute(
        sql`update incidents
               set status = 'closed', outcome = ${body.outcome ?? null}, closed_at = ${now.toISOString()},
                   closed_note = ${maskOrNull(body.note)}, version = version + 1,
                   updated_at = ${now.toISOString()}
             where id = ${id}`,
      );
      await addEvent(tx, {
        incidentId: id,
        kind: 'closed',
        now,
        operatorId: actor.operatorId,
        note: body.note ?? null,
      });
    } else {
      await tx.execute(
        sql`update incidents set status = ${body.status}, version = version + 1,
                   updated_at = ${now.toISOString()}
             where id = ${id}`,
      );
      await addEvent(tx, {
        incidentId: id,
        kind: 'status_changed',
        now,
        operatorId: actor.operatorId,
        note: body.note ?? null,
      });
    }
    await audit(tx, actor, 'incident.status_changed', cur, {
      status: body.status,
      outcome: body.status === 'closed' ? body.outcome : undefined,
    });
    return getIncident(tx, id, now);
  });
}

/**
 * §3 `POST /ops/v1/incidents/:id/tenants` (AC-3): adds tenants as `possible`; ones already
 * listed are ignored; an unknown or purged ID is `tenant_not_found` (nothing is added).
 */
export async function addIncidentTenants(
  opDb: ZoneDb,
  id: string,
  tenantIds: string[],
  actor: OperatorActor,
  now: Date,
): Promise<OpsIncident> {
  return opDb.db.transaction(async (tx) => {
    const cur = await lockIncident(tx, id);
    const unique = [...new Set(tenantIds.map((t) => t.toLowerCase()))];
    const names = await namesOf(tx, unique);
    if (unique.some((t) => !names.has(t))) throw new IncidentError('tenant_not_found');
    const { rows } = await tx.execute<{ target_tenant_id: string }>(
      sql`insert into incident_tenants (incident_id, target_tenant_id, added_at, added_by)
          select ${id}, t, ${now.toISOString()}::timestamptz, ${actor.operatorId}
            from unnest(${`{${unique.join(',')}}`}::uuid[]) as t
          on conflict do nothing
          returning target_tenant_id`,
    );
    for (const r of rows) {
      await addEvent(tx, {
        incidentId: id,
        kind: 'tenant_added',
        now,
        operatorId: actor.operatorId,
        tenantId: r.target_tenant_id,
      });
      await audit(tx, actor, 'incident.tenant_added', cur, {}, r.target_tenant_id);
    }
    return getIncident(tx, id, now);
  });
}

/**
 * §3 `PATCH /ops/v1/incidents/:id/tenants/:tenantId` (AC-3, D3): `affected` sets `confirmed_at`
 * once (the 24-hour clock) and moves a `suspected`/`assessing` incident to `confirmed`;
 * `not_affected` is refused once the tenant has a notice (`notice_sent`).
 */
export async function assessIncidentTenant(
  opDb: ZoneDb,
  id: string,
  tenantId: string,
  body: OpsIncidentTenantBody,
  actor: OperatorActor,
  now: Date,
): Promise<OpsIncident> {
  return opDb.db.transaction(async (tx) => {
    const cur = await lockIncident(tx, id);
    if (!UUID_RE.test(tenantId)) throw new IncidentError('not_found');
    const { rows } = await tx.execute<{ state: string }>(
      sql`select state from incident_tenants
           where incident_id = ${id} and target_tenant_id = ${tenantId} for update`,
    );
    if (!rows[0]) throw new IncidentError('not_found');
    if (body.state === 'not_affected') {
      const notices = await tx.execute(
        sql`select 1 from incident_notices
             where incident_id = ${id} and target_tenant_id = ${tenantId} limit 1`,
      );
      if (notices.rows.length) throw new IncidentError('notice_sent');
    }
    const individuals =
      body.individuals === undefined ? sql`individuals` : sql`${body.individuals}::int`;
    await tx.execute(
      sql`update incident_tenants
             set state = ${body.state}, assessed_by = ${actor.operatorId},
                 individuals = ${individuals},
                 confirmed_at = case when ${body.state} = 'affected'
                                     then coalesce(confirmed_at, ${now.toISOString()}::timestamptz)
                                     else confirmed_at end
           where incident_id = ${id} and target_tenant_id = ${tenantId}`,
    );
    await addEvent(tx, {
      incidentId: id,
      kind: body.state === 'affected' ? 'tenant_affected' : 'tenant_not_affected',
      now,
      operatorId: actor.operatorId,
      tenantId,
      note: body.note ?? null,
    });
    await audit(tx, actor, 'incident.tenant_assessed', cur, { state: body.state }, tenantId);
    if (body.state === 'affected' && (cur.status === 'suspected' || cur.status === 'assessing')) {
      await tx.execute(
        sql`update incidents set status = 'confirmed', version = version + 1,
                   updated_at = ${now.toISOString()}
             where id = ${id}`,
      );
      await addEvent(tx, {
        incidentId: id,
        kind: 'status_changed',
        now,
        operatorId: actor.operatorId,
      });
      await audit(tx, actor, 'incident.status_changed', cur, { status: 'confirmed' });
    }
    return getIncident(tx, id, now);
  });
}

/** §3 `POST /ops/v1/incidents/:id/notes`: a timeline note; allowed on a closed incident too. */
export async function noteIncident(
  opDb: ZoneDb,
  id: string,
  note: string,
  actor: OperatorActor,
  now: Date,
): Promise<OpsIncident> {
  return opDb.db.transaction(async (tx) => {
    const cur = await lockIncident(tx, id, { allowClosed: true });
    await addEvent(tx, { incidentId: id, kind: 'note', now, operatorId: actor.operatorId, note });
    await audit(tx, actor, 'incident.noted', cur);
    return getIncident(tx, id, now);
  });
}

interface NoticeTarget {
  inc: IncidentRow;
  tenantName: string;
  individuals: number | null;
}

async function noticeTarget(tx: Tx, inc: IncidentRow, tenantId: string): Promise<NoticeTarget> {
  if (!UUID_RE.test(tenantId)) throw new IncidentError('not_found');
  const { rows } = await tx.execute<{ state: string; individuals: number | null }>(
    sql`select state, individuals from incident_tenants
         where incident_id = ${inc.id} and target_tenant_id = ${tenantId} for update`,
  );
  const t = rows[0];
  if (!t) throw new IncidentError('not_found');
  if (t.state !== 'affected') throw new IncidentError('not_affected');
  const names = await namesOf(tx, [tenantId]);
  return { inc, tenantName: names.get(tenantId) ?? 'your business', individuals: t.individuals };
}

function render(
  t: NoticeTarget,
  kind: IncidentNoticeKind,
  supportEmail: string | null,
  now: Date,
): ReturnType<typeof renderIncidentNotice> {
  return renderIncidentNotice({
    kind,
    ref: t.inc.ref,
    tenantName: t.tenantName,
    summary: t.inc.summary,
    source: t.inc.source,
    detectedAt: t.inc.detected_at,
    occurredFrom: t.inc.occurred_from,
    occurredTo: t.inc.occurred_to,
    cause: t.inc.cause,
    dataCategories: t.inc.data_categories,
    harm: t.inc.harm,
    containment: t.inc.containment,
    tenantSteps: t.inc.tenant_steps,
    individuals: t.individuals,
    supportEmail: supportEmail ?? 'our support team',
    preparedAt: now,
  });
}

async function recipientCount(tx: Tx, tenantId: string): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(
    sql`select incident_notice_recipient_count(${tenantId}) as n`,
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * §3 `GET …/tenants/:tenantId/notice-preview` (AC-4): the exact text that queuing would freeze
 * now, with the recipient count and the facts still missing. `not_affected` unless affected.
 */
export async function previewIncidentNotice(
  opDb: ZoneDb,
  id: string,
  tenantId: string,
  kind: IncidentNoticeKind,
  supportEmail: string | null,
  now: Date,
): Promise<OpsIncidentNoticePreview> {
  return opDb.db.transaction(async (tx) => {
    const inc = await lockIncident(tx, id, { allowClosed: true });
    const target = await noticeTarget(tx, inc, tenantId);
    const n = render(target, kind, supportEmail, now);
    return {
      subject: n.subject,
      text: n.text,
      missing: n.missing,
      recipients: await recipientCount(tx, tenantId),
    };
  });
}

/**
 * §3 `POST …/tenants/:tenantId/notices` (AC-5, D4): renders the notice and stores it frozen for
 * the scheduler to send (ADR-012: nothing is emailed in the request). One unsent notice per
 * tenant (`notice_pending`); one sent initial (`notice_sent`); an update needs a sent initial
 * (`no_initial`); a notice always names a contact (`no_support_email`). The route checks
 * step-up first.
 */
export async function queueIncidentNotice(
  opDb: ZoneDb,
  id: string,
  tenantId: string,
  kind: IncidentNoticeKind,
  supportEmail: string | null,
  actor: OperatorActor,
  now: Date,
): Promise<OpsIncident> {
  if (!supportEmail) throw new IncidentError('no_support_email');
  return opDb.db.transaction(async (tx) => {
    const inc = await lockIncident(tx, id);
    const target = await noticeTarget(tx, inc, tenantId);
    const { rows: existing } = await tx.execute<{
      kind: IncidentNoticeKind;
      sent_at: Ts | null;
      failed_at: Ts | null;
    }>(
      sql`select kind, sent_at, failed_at from incident_notices
           where incident_id = ${id} and target_tenant_id = ${tenantId}`,
    );
    if (existing.some((n) => n.sent_at === null && n.failed_at === null))
      throw new IncidentError('notice_pending');
    const initialSent = existing.some((n) => n.kind === 'initial' && n.sent_at !== null);
    if (kind === 'update' && !initialSent) throw new IncidentError('no_initial');
    if (kind === 'initial' && initialSent) throw new IncidentError('notice_sent');
    const n = render(target, kind, supportEmail, now);
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into incident_notices
            (incident_id, target_tenant_id, kind, subject, body, queued_at, queued_by, next_attempt_at)
          values (${id}, ${tenantId}, ${kind}, ${n.subject}, ${n.text}, ${now.toISOString()},
                  ${actor.operatorId}, ${now.toISOString()})
          returning id`,
    );
    const noticeId = rows[0]!.id;
    await addEvent(tx, {
      incidentId: id,
      kind: 'notice_queued',
      now,
      operatorId: actor.operatorId,
      tenantId,
      noticeId,
    });
    await audit(tx, actor, 'incident.notice_queued', inc, { kind, noticeId }, tenantId);
    return getIncident(tx, id, now);
  });
}
