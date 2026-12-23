import { sql, type ZoneDb } from '@kaki/db';
import type { Email, Mailer } from '@kaki/platform';

/** Alerts emailed per tick (§5.4). */
export const ALERT_EMAIL_BATCH = 20;

type AlertRow = {
  id: string;
  kind: 'spend_spike' | 'conversation_limit' | 'message_limit' | 'automation_suspect';
  tenant_id: string;
  tenant_name: string;
  detail: Record<string, unknown>;
  raised_at: Date | string;
};

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0));
const usd = (v: unknown) => `US$${num(v).toFixed(2)}`;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Subject and body lines of one alert email: numbers and the tenant's name only (§5.4). */
export function alertEmailText(a: Pick<AlertRow, 'kind' | 'tenant_name' | 'detail'>): {
  subject: string;
  lines: string[];
} {
  const d = a.detail;
  const t = a.tenant_name || 'A tenant';
  switch (a.kind) {
    case 'spend_spike': {
      const ratio = d['ratio'];
      return {
        subject:
          typeof ratio === 'number'
            ? `Spend spike: ${t} at ${ratio.toFixed(2)}× its average`
            : `Spend spike: ${t} spent ${usd(d['todayUsd'])} today`,
        lines: [
          `Model spend today (${String(d['day'])}, Singapore time): ${usd(d['todayUsd'])}.`,
          num(d['baselineDays']) >= 7
            ? `Daily average over the previous ${num(d['baselineDays'])} days: ${usd(d['averageUsd'])}.`
            : `The tenant is ${num(d['baselineDays'])} days old, so there is no average yet.`,
        ],
      };
    }
    case 'conversation_limit':
      return {
        subject: `Abuse flag: ${t} hit its new-conversation limit`,
        lines: [
          `${num(d['refused'])} new widget conversations were refused in the hour from ${String(d['hour'])}:00 (Singapore time).`,
        ],
      };
    case 'message_limit':
      return {
        subject: `Abuse flag: ${t} refused ${num(d['refused'])} widget messages`,
        lines: [
          `${num(d['refused'])} widget messages from ${num(d['visitors'])} visitors were refused in the hour from ${String(d['hour'])}:00 (Singapore time).`,
        ],
      };
    case 'automation_suspect':
      return {
        subject: `Abuse flag: ${t} had ${num(d['conversations'])} likely automated conversations`,
        lines: [
          `${num(d['conversations'])} widget conversations without normal visitor interaction started in the hour from ${String(d['hour'])}:00 (Singapore time). They were served normally.`,
        ],
      };
  }
}

/**
 * Emails new operator alerts (GOV-13; FEAT-071 §5.4, D7), in the outbox zone: up to
 * `ALERT_EMAIL_BATCH` alerts are claimed (marked emailed in the same statement) and each goes to
 * every active operator, with a link to the console's Alerts page. One attempt per alert: a
 * failed send is counted and left for the console. Returns the counts.
 */
export async function emailOperatorAlerts(
  zdb: ZoneDb,
  mailer: Mailer,
  consoleUrl: string,
): Promise<{ alerts: number; sent: number; failed: number }> {
  const { rows: alerts } = await zdb.db.execute<AlertRow>(
    sql`select id, kind, tenant_id, tenant_name, detail, raised_at
          from ops_alerts_to_email(${ALERT_EMAIL_BATCH})`,
  );
  if (alerts.length === 0) return { alerts: 0, sent: 0, failed: 0 };
  const { rows: recipients } = await zdb.db.execute<{ email: string }>(
    sql`select email from ops_alert_recipients()`,
  );
  const link = `${consoleUrl.replace(/\/+$/, '')}/alerts`;
  let sent = 0;
  let failed = 0;
  for (const a of alerts) {
    const { subject, lines } = alertEmailText(a);
    const text = [...lines, '', `Open the alert: ${link}`].join('\n');
    const html = [
      ...lines.map((l) => `<p>${escapeHtml(l)}</p>`),
      `<p><a href="${escapeHtml(link)}">Open the alert</a></p>`,
    ].join('\n');
    for (const r of recipients) {
      const email: Email = { to: r.email, subject, text, html };
      try {
        await mailer.send(email);
        sent += 1;
      } catch {
        failed += 1;
      }
    }
  }
  return { alerts: alerts.length, sent, failed };
}
