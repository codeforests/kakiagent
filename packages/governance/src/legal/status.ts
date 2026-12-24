import type { TermsDocument, TermsStatus } from '@kaki/contracts';
import { desc, eq, schema, type Tx } from '@kaki/db';
import { audit } from '../audit.js';
import { auditCode } from '../payload.js';
import { snapshotDiff } from './diff.js';
import { effectiveOn, legalVersions, type LegalVersion } from './versions.js';

export const TERMS_DOCS: readonly TermsDocument[] = ['tos', 'aup', 'dpa'];

/** A version label as an audit code (labels may hold capitals; codes are lower case). */
export const versionCode = (v: string) => auditCode(v.toLowerCase());

/** 409 `terms_changed`: the versions sent are not the ones waiting for acceptance. */
export class TermsChangedError extends Error {
  readonly code = 'terms_changed' as const;
  constructor() {
    super('terms_changed');
  }
}

interface Acceptance {
  document: TermsDocument;
  version: string;
  acceptedAt: Date;
}

async function acceptances(tx: Tx, tenantId: string): Promise<Acceptance[]> {
  const t = schema.termsAcceptances;
  return tx
    .select({ document: t.document, version: t.version, acceptedAt: t.acceptedAt })
    .from(t)
    .where(eq(t.tenantId, tenantId))
    .orderBy(desc(t.acceptedAt));
}

/**
 * The tenant's terms state at `now` (AUTH-08; FEAT-073 §3, D4). Per document: `required` when
 * the latest material version in effect isn't covered (accepted, or a later version accepted),
 * `due` when a scheduled material version isn't covered, else `ok`. `toAccept` is the newest
 * non-withdrawn material version not yet covered. Dashboard zone (RLS binds the tenant).
 */
export async function termsStatus(
  tx: Tx,
  tenantId: string,
  now: Date,
  canAccept: boolean,
): Promise<TermsStatus> {
  const versions = await legalVersions(tx, now);
  const accepted = await acceptances(tx, tenantId);
  const documents = TERMS_DOCS.map((document) => {
    const { current, history } = versions[document];
    const live = history.filter((v) => !v.withdrawnAt);
    const seqOf = new Map(history.map((v) => [v.version, v.seq]));
    const mine = accepted.filter((a) => a.document === document);
    const covered = Math.max(0, ...mine.map((a) => seqOf.get(a.version) ?? 0));
    const open = live.filter((v) => v.material && v.seq > covered);
    const required = open.some((v) => v.effectiveAt <= now);
    const due = !required && open.length > 0;
    const next = open.sort((a, b) => b.seq - a.seq)[0] ?? null;
    const latest = mine[0];
    return {
      document,
      title: current.title,
      state: required ? ('required' as const) : due ? ('due' as const) : ('ok' as const),
      accepted: latest
        ? { version: latest.version, acceptedAt: latest.acceptedAt.toISOString() }
        : null,
      current: { version: current.version, effectiveOn: effectiveOn(current) },
      toAccept: next
        ? { version: next.version, effectiveOn: effectiveOn(next), summary: next.summary }
        : null,
    };
  });
  const sp = versions.subprocessors;
  let subProcessorChange: TermsStatus['subProcessorChange'] = null;
  if (sp.scheduled?.snapshot && sp.current.snapshot) {
    const d = snapshotDiff(sp.current.snapshot, sp.scheduled.snapshot);
    subProcessorChange = {
      version: sp.scheduled.version,
      effectiveOn: effectiveOn(sp.scheduled),
      added: d.added,
      changed: d.changed.map((c) => c.name),
    };
  }
  return { documents, subProcessorChange, canAccept };
}

/** True when no document is `required` (go-live readiness `terms`, AC-6). */
export async function termsInForce(tx: Tx, tenantId: string, now: Date): Promise<boolean> {
  const s = await termsStatus(tx, tenantId, now, false);
  return s.documents.every((d) => d.state !== 'required');
}

/**
 * The Owner accepts the versions waiting (AUTH-08 re-acceptance; FEAT-073 §3, D4, D11). The
 * list must equal the server's `toAccept` set, or `TermsChangedError`. One `terms_acceptances`
 * row per document and one `terms.accepted` chain entry (version codes only).
 */
export async function acceptTerms(
  tx: Tx,
  input: {
    tenantId: string;
    userId: string;
    versions: { document: TermsDocument; version: string }[];
    now: Date;
  },
): Promise<void> {
  const status = await termsStatus(tx, input.tenantId, input.now, true);
  const want = status.documents
    .filter((d) => d.toAccept)
    .map((d) => `${d.document}:${d.toAccept!.version}`)
    .sort();
  const got = input.versions.map((v) => `${v.document}:${v.version}`).sort();
  if (want.length === 0 || want.join('|') !== got.join('|')) throw new TermsChangedError();
  await tx.insert(schema.termsAcceptances).values(
    input.versions.map((v) => ({
      tenantId: input.tenantId,
      userId: input.userId,
      document: v.document,
      version: v.version,
      acceptedAt: input.now,
    })),
  );
  await audit.append(tx, input.tenantId, {
    action: 'terms.accepted',
    actorType: 'user',
    actorId: input.userId,
    subjectType: 'tenant',
    subjectId: input.tenantId,
    related: [{ type: 'user', id: input.userId }],
    payload: {
      ...Object.fromEntries(input.versions.map((v) => [v.document, versionCode(v.version)])),
      reason: auditCode('reaccept'),
    },
  });
}

export type { LegalVersion };
