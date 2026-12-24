import { sql, withTenant, type ZoneDb } from '@kaki/db';
import type { Mailer } from '@kaki/platform';
import { audit } from '../audit.js';
import { auditCode } from '../payload.js';
import { versionCode } from './status.js';

/** Notices claimed per tick (§5.4). */
export const LEGAL_SEND_BATCH = 20;

type DueRow = {
  id: string;
  version_id: string;
  target_tenant_id: string;
  kind: 'notice' | 'withdrawn';
  roles: string[];
  document: string;
  version: string;
  subject: string;
  body: string;
  attempts: number;
};

export interface LegalSendResult {
  notices: number;
  sent: number;
  retried: number;
  failed: number;
}

/**
 * Sends queued legal notices (GOV-07, AUTH-08; FEAT-073 §5.4, D5), in the outbox zone, as
 * FEAT-072's incident notices: claims due notices, emails the frozen subject and text to the
 * tenant's active members with the notice's roles (the Owner for terms; Owner and Admins for
 * sub-processors; addresses read now, never stored), then records the result. Sent when at
 * least one address accepted it; otherwise retried with backoff, failed after 24 h (in
 * `legal_notice_result`). A sent notice appends `legal.notified` to the tenant's chain in the
 * same transaction, codes only. Returns counts; logs nothing itself.
 */
export async function sendLegalNotices(
  zdb: ZoneDb,
  mailer: Mailer,
  now: Date,
): Promise<LegalSendResult> {
  const out: LegalSendResult = { notices: 0, sent: 0, retried: 0, failed: 0 };
  const { rows: due } = await zdb.db.execute<DueRow>(
    sql`select id, version_id, target_tenant_id, kind, roles, document, version, subject, body,
               attempts
          from legal_notices_due(${now.toISOString()}::timestamptz, ${LEGAL_SEND_BATCH})`,
  );
  for (const n of due) {
    out.notices += 1;
    const { rows: recipients } = await zdb.db.execute<{ email: string }>(
      sql`select email from legal_notice_recipients(${n.target_tenant_id},
                                                    ${`{${n.roles.join(',')}}`}::text[])`,
    );
    let accepted = 0;
    for (const r of recipients) {
      try {
        // Plain text only: an empty html sends no HTML part.
        await mailer.send({ to: r.email, subject: n.subject, text: n.body, html: '' });
        accepted += 1;
      } catch {
        // Counted below; the notice retries if nobody accepted it.
      }
    }
    const ok = accepted > 0;
    const result = await withTenant(zdb, n.target_tenant_id, async (tx) => {
      const { rows } = await tx.execute<{ r: string }>(
        sql`select legal_notice_result(${n.id}, ${ok}, ${ok ? accepted : null}::int,
                                       ${now.toISOString()}::timestamptz) as r`,
      );
      const r = rows[0]?.r ?? 'noop';
      if (r === 'sent')
        await audit.append(tx, n.target_tenant_id, {
          action: 'legal.notified',
          actorType: 'system',
          subjectType: 'legal_document',
          subjectId: n.version_id,
          payload: {
            document: auditCode(n.document),
            version: versionCode(n.version),
            kind: auditCode(n.kind),
          },
        });
      return r;
    });
    if (result === 'sent') out.sent += 1;
    else if (result === 'retry') out.retried += 1;
    else if (result === 'failed') out.failed += 1;
  }
  return out;
}
