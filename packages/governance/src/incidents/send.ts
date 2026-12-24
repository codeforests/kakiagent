import { sql, withTenant, type ZoneDb } from '@kaki/db';
import type { Mailer } from '@kaki/platform';
import { audit } from '../audit.js';
import { auditCode } from '../payload.js';

/** Notices claimed per tick (§5.4). */
export const INCIDENT_SEND_BATCH = 20;

type DueRow = {
  id: string;
  incident_id: string;
  ref: string;
  target_tenant_id: string;
  kind: 'initial' | 'update';
  subject: string;
  body: string;
  attempts: number;
};

export interface IncidentSendResult {
  notices: number;
  sent: number;
  retried: number;
  failed: number;
}

/**
 * Sends queued tenant notices (GOV-10; FEAT-072 §5.4, D2), in the outbox zone: claims due
 * notices, emails the frozen subject and text to each active Owner and Admin of that tenant
 * (addresses read now, never stored), then records the result. A notice counts as sent when at
 * least one address accepted it (the count is stored); none accepted, or no recipients, retries
 * with backoff and fails after 24 h with an operator alert (in `incident_notice_result`). A sent
 * notice appends `incident.notified` to the tenant's chain in the same transaction, codes only.
 * Returns counts; logs nothing itself.
 */
export async function sendIncidentNotices(
  zdb: ZoneDb,
  mailer: Mailer,
  now: Date,
): Promise<IncidentSendResult> {
  const out: IncidentSendResult = { notices: 0, sent: 0, retried: 0, failed: 0 };
  const { rows: due } = await zdb.db.execute<DueRow>(
    sql`select id, incident_id, ref, target_tenant_id, kind, subject, body, attempts
          from incident_notices_due(${now.toISOString()}::timestamptz, ${INCIDENT_SEND_BATCH})`,
  );
  for (const n of due) {
    out.notices += 1;
    const { rows: recipients } = await zdb.db.execute<{ email: string }>(
      sql`select email from incident_notice_recipients(${n.target_tenant_id})`,
    );
    let accepted = 0;
    for (const r of recipients) {
      try {
        // Plain text only (§5.2): an empty html sends no HTML part.
        await mailer.send({ to: r.email, subject: n.subject, text: n.body, html: '' });
        accepted += 1;
      } catch {
        // Counted below; the notice retries if nobody accepted it.
      }
    }
    const ok = accepted > 0;
    const result = await withTenant(zdb, n.target_tenant_id, async (tx) => {
      const { rows } = await tx.execute<{ r: string }>(
        sql`select incident_notice_result(${n.id}, ${ok}, ${ok ? accepted : null}::int,
                                          ${now.toISOString()}::timestamptz) as r`,
      );
      const r = rows[0]?.r ?? 'noop';
      if (r === 'sent')
        await audit.append(tx, n.target_tenant_id, {
          action: 'incident.notified',
          actorType: 'system',
          subjectType: 'incident',
          subjectId: n.incident_id,
          payload: { ref: auditCode(n.ref.toLowerCase()), kind: auditCode(n.kind) },
        });
      return r;
    });
    if (result === 'sent') out.sent += 1;
    else if (result === 'retry') out.retried += 1;
    else if (result === 'failed') out.failed += 1;
  }
  return out;
}

/** The 12-hour alert sweep (§5.4, D3): `ops_incident_due_sweep(now)`; returns new alerts. */
export async function sweepIncidentDue(zdb: ZoneDb, now: Date): Promise<number> {
  const { rows } = await zdb.db.execute<{ n: number }>(
    sql`select ops_incident_due_sweep(${now.toISOString()}::timestamptz) as n`,
  );
  return Number(rows[0]?.n ?? 0);
}
