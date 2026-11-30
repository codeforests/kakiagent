import {
  RETENTION_DEFAULT_MONTHS,
  RETENTION_PREVIEW_CAP,
  RetentionCounts,
  type RetentionBody,
  type RetentionErrorCode,
  type RetentionMonths,
  type RetentionPreview,
  type RetentionSettings,
} from '@kaki/contracts';
import { and, eq, schema, sql, type Tx } from '@kaki/db';
import { audit } from '../audit.js';
import { nextRunAt, wouldShorten } from './schedule.js';

const rs = schema.retentionSettings;

/** A refused retention change, mapped to its HTTP status by the API (§3). */
export class RetentionError extends Error {
  constructor(
    readonly code: RetentionErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'RetentionError';
  }
}

export const ZERO_RETENTION_COUNTS: RetentionCounts = {
  conversations: 0,
  messages: 0,
  attachments: 0,
  leads: 0,
  contacts: 0,
};

const iso = (d: Date | string) => new Date(d).toISOString();

/** The periods in force and the last run (§5.1); defaults at version 0 when never saved. */
export async function retentionSettings(
  tx: Tx,
  tenantId: string,
  now: Date = new Date(),
): Promise<RetentionSettings> {
  const [row] = await tx.select().from(rs).where(eq(rs.tenantId, tenantId));
  const lastRun =
    row?.lastRunOn && row.lastRunAt
      ? {
          on: row.lastRunOn,
          at: iso(row.lastRunAt),
          counts: RetentionCounts.parse({ ...ZERO_RETENTION_COUNTS, ...(row.lastCounts ?? {}) }),
          complete: row.runComplete,
        }
      : null;
  return {
    version: row?.version ?? 0,
    conversationMonths: (row?.conversationMonths ?? RETENTION_DEFAULT_MONTHS) as RetentionMonths,
    leadMonths: (row?.leadMonths ?? RETENTION_DEFAULT_MONTHS) as RetentionMonths,
    lastRun,
    nextRunAt: iso(nextRunAt(now, lastRun)),
  };
}

/**
 * Saves the periods as a compare-and-set on `version` (0 inserts the first row) and audits
 * `retention.updated` with the old and new months only. The API asks for re-auth before calling
 * this when `wouldShorten` (D6).
 */
export async function saveRetention(
  tx: Tx,
  tenantId: string,
  body: RetentionBody,
  userId: string,
  now: Date = new Date(),
): Promise<{ settings: RetentionSettings; shortened: boolean }> {
  const current = await retentionSettings(tx, tenantId, now);
  if (body.version !== current.version) throw new RetentionError('state_changed');
  const values = {
    conversationMonths: body.conversationMonths,
    leadMonths: body.leadMonths,
    version: body.version + 1,
    updatedBy: userId,
    updatedAt: now,
  };
  const saved =
    body.version === 0
      ? await tx
          .insert(rs)
          .values({ tenantId, ...values })
          .onConflictDoNothing()
          .returning({ v: rs.version })
      : await tx
          .update(rs)
          .set(values)
          .where(and(eq(rs.tenantId, tenantId), eq(rs.version, body.version)))
          .returning({ v: rs.version });
  if (saved.length === 0) throw new RetentionError('state_changed');
  await audit.append(tx, tenantId, {
    action: 'retention.updated',
    actorType: 'user',
    actorId: userId,
    subjectType: 'tenant',
    subjectId: tenantId,
    payload: {
      conversationMonths: body.conversationMonths,
      leadMonths: body.leadMonths,
      previousConversationMonths: current.conversationMonths,
      previousLeadMonths: current.leadMonths,
    },
  });
  return {
    settings: await retentionSettings(tx, tenantId, now),
    shortened: wouldShorten(current, body),
  };
}

/** What the next run would delete under these periods, holds applied, capped (§3, D4, D6). */
export async function previewRetention(
  tx: Tx,
  periods: { conversationMonths: RetentionMonths; leadMonths: RetentionMonths },
): Promise<RetentionPreview> {
  const { rows } = await tx.execute<{ p: RetentionPreview }>(
    sql`select retention_preview(${periods.conversationMonths}::int, ${periods.leadMonths}::int, ${RETENTION_PREVIEW_CAP}::int) as p`,
  );
  return rows[0]!.p;
}

/** The periods in force, for the hosted notice (D10); readable from the visitor zone. */
export async function retentionPeriods(
  tx: Tx,
  tenantId: string,
): Promise<{ conversationMonths: RetentionMonths; leadMonths: RetentionMonths }> {
  const [row] = await tx
    .select({ c: rs.conversationMonths, l: rs.leadMonths })
    .from(rs)
    .where(eq(rs.tenantId, tenantId));
  return {
    conversationMonths: (row?.c ?? RETENTION_DEFAULT_MONTHS) as RetentionMonths,
    leadMonths: (row?.l ?? RETENTION_DEFAULT_MONTHS) as RetentionMonths,
  };
}
