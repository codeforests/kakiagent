import type { OpsLegalError, OpsLegalPublish, SnapshotDiff } from '@kaki/contracts';
import { schema, sql, type Tx } from '@kaki/db';
import { registrySnapshot, snapshotDiff, snapshotsEqual } from './diff.js';
import { renderLegalNotice, renderLegalWithdrawal } from './notice.js';
import { earliestEffective, effectiveAtOf, needsNotice, sgtDay } from './rules.js';
import {
  allVersions,
  inEffect,
  LEGAL_TITLES,
  scheduledOf,
  versionById,
  type LegalVersion,
} from './versions.js';

/** A refused publish or withdrawal (FEAT-073 §3), mapped through the api's `OPS_ERRORS`. */
export class LegalPublishError extends Error {
  override name = 'LegalPublishError';
  constructor(
    readonly code: OpsLegalError | 'not_found',
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/**
 * The first character the PDF's standard fonts can't draw (WinAnsi, Windows-1252), or null.
 * Line breaks and tabs are allowed; paragraphs are rebuilt from them (D7).
 */
const CP1252_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
export function firstNonWinAnsi(text: string): string | null {
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c === 0x0a || c === 0x0d || c === 0x09) continue;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || CP1252_EXTRA.has(ch)) continue;
    return ch;
  }
  return null;
}

export interface PublishContext {
  operatorId: string;
  now: Date;
  /** `SUPPORT_EMAIL`; a version that needs notice is refused without it. */
  supportEmail: string | null;
  /** The dashboard origin for links in the notice. */
  appUrl: string;
}

const lock = (tx: Tx, document: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`legal_documents:${document}`}))`);

/**
 * Publishes a version (GOV-07, AUTH-08; FEAT-073 §3, §5.1, D1, D3, D5), in the operator zone:
 * under a per-document advisory lock it refuses a duplicate label, a second scheduled version,
 * an unchanged sub-processor list (the list is the code registry, D2), a past day, a day sooner
 * than the notice allows and DPA text the PDF can't draw; then inserts the row with its frozen
 * notice and withdrawal texts and fans out one notice per tenant when one is needed. The
 * caller writes the operator audit in the same transaction.
 */
export async function publishLegalVersion(
  tx: Tx,
  input: OpsLegalPublish,
  ctx: PublishContext,
): Promise<{ version: LegalVersion; notices: number; diff: SnapshotDiff | null }> {
  const { document } = input;
  const { now } = ctx;
  await lock(tx, document);
  const rows = await allVersions(tx, document);
  if (rows.some((r) => r.version === input.version)) throw new LegalPublishError('version_exists');
  if (scheduledOf(rows, now)) throw new LegalPublishError('version_scheduled');

  let snapshot = null;
  let diff: SnapshotDiff | null = null;
  if (document === 'subprocessors') {
    const current = inEffect(rows, now)!;
    snapshot = registrySnapshot();
    if (snapshotsEqual(current.snapshot!, snapshot)) throw new LegalPublishError('no_changes');
    diff = snapshotDiff(current.snapshot!, snapshot);
  }
  const material = document === 'subprocessors' ? false : (input.material ?? true);
  const notice = needsNotice(document, material, diff);

  if (input.effectiveOn < sgtDay(now)) throw new LegalPublishError('effective_in_past');
  const earliest = earliestEffective(now, notice);
  if (input.effectiveOn < earliest) throw new LegalPublishError('effective_too_soon', { earliest });
  const body = document === 'subprocessors' ? null : input.body?.trim() || null;
  if (document === 'dpa' && body) {
    const ch = firstNonWinAnsi(body);
    if (ch) throw new LegalPublishError('unsupported_characters', { char: ch });
  }
  if (notice && !ctx.supportEmail) throw new LegalPublishError('no_support_email');

  const title = LEGAL_TITLES[document];
  const effectiveAt = effectiveAtOf(input.effectiveOn, now);
  const texts = notice
    ? (() => {
        const n = renderLegalNotice({
          document,
          title,
          version: input.version,
          effectiveOn: input.effectiveOn,
          summary: input.summary,
          diff,
          snapshot,
          appUrl: ctx.appUrl,
          supportEmail: ctx.supportEmail,
        });
        return {
          noticeSubject: n.subject,
          noticeBody: n.text,
          withdrawalBody: renderLegalWithdrawal({
            document,
            title,
            version: input.version,
            effectiveOn: input.effectiveOn,
          }),
        };
      })()
    : { noticeSubject: null, noticeBody: null, withdrawalBody: null };

  const [row] = await tx
    .insert(schema.legalDocuments)
    .values({
      document,
      seq: Math.max(0, ...rows.map((r) => r.seq)) + 1,
      version: input.version,
      title,
      summary: input.summary,
      body,
      snapshot: snapshot as Record<string, unknown> | null,
      material,
      needsNotice: notice,
      ...texts,
      publishedAt: now,
      publishedBy: ctx.operatorId,
      effectiveAt,
    })
    .returning({ id: schema.legalDocuments.id });
  let notices = 0;
  if (notice) {
    const { rows: n } = await tx.execute<{ n: number }>(
      sql`select legal_notice_fanout(${row!.id}, 'notice', ${now.toISOString()}::timestamptz) as n`,
    );
    notices = Number(n[0]?.n ?? 0);
  }
  return { version: (await versionById(tx, row!.id))!, notices, diff };
}

/**
 * Withdraws a scheduled version (FEAT-073 D1, D5): only before it takes effect. Unsent notices
 * are cancelled and tenants already told get a withdrawal email. The caller audits.
 */
export async function withdrawLegalVersion(
  tx: Tx,
  id: string,
  ctx: { operatorId: string; now: Date },
): Promise<{ version: LegalVersion; notices: number }> {
  const existing = await versionById(tx, id);
  if (!existing) throw new LegalPublishError('not_found');
  await lock(tx, existing.document);
  const v = (await versionById(tx, id))!;
  if (v.withdrawnAt || v.effectiveAt <= ctx.now) throw new LegalPublishError('not_scheduled');
  await tx.execute(
    sql`update legal_documents set withdrawn_at = ${ctx.now.toISOString()}::timestamptz,
               withdrawn_by = ${ctx.operatorId} where id = ${id}`,
  );
  const { rows } = await tx.execute<{ n: number }>(
    sql`select legal_notice_fanout(${id}, 'withdrawn', ${ctx.now.toISOString()}::timestamptz) as n`,
  );
  return { version: (await versionById(tx, id))!, notices: Number(rows[0]?.n ?? 0) };
}
