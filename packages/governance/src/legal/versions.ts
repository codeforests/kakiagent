import type {
  LegalDocument,
  LegalVersionStatus,
  SubProcessorSnapshot,
  TermsDocument,
} from '@kaki/contracts';
import { LEGAL_DOCUMENTS } from '@kaki/contracts';
import { and, asc, eq, schema, type Tx } from '@kaki/db';
import { normalizeSnapshot } from './diff.js';
import { sgtDay } from './rules.js';

/** One published version (FEAT-073 §4). Read in any zone: published legal text is public. */
export interface LegalVersion {
  id: string;
  document: LegalDocument;
  seq: number;
  version: string;
  title: string;
  summary: string;
  body: string | null;
  snapshot: SubProcessorSnapshot | null;
  material: boolean;
  needsNotice: boolean;
  noticeSubject: string | null;
  noticeBody: string | null;
  withdrawalBody: string | null;
  publishedAt: Date;
  publishedBy: string | null;
  effectiveAt: Date;
  withdrawnAt: Date | null;
}

/** Per document: the version in effect, the scheduled one and the history, newest first. */
export interface DocumentVersions {
  current: LegalVersion;
  scheduled: LegalVersion | null;
  history: LegalVersion[];
}

export const LEGAL_TITLES: Record<LegalDocument, string> = {
  tos: 'Terms of Service',
  aup: 'Acceptable Use Policy',
  dpa: 'Data Processing Agreement',
  subprocessors: 'Sub-processors and transfers',
};

const COLUMNS = {
  id: schema.legalDocuments.id,
  document: schema.legalDocuments.document,
  seq: schema.legalDocuments.seq,
  version: schema.legalDocuments.version,
  title: schema.legalDocuments.title,
  summary: schema.legalDocuments.summary,
  body: schema.legalDocuments.body,
  snapshot: schema.legalDocuments.snapshot,
  material: schema.legalDocuments.material,
  needsNotice: schema.legalDocuments.needsNotice,
  noticeSubject: schema.legalDocuments.noticeSubject,
  noticeBody: schema.legalDocuments.noticeBody,
  withdrawalBody: schema.legalDocuments.withdrawalBody,
  publishedAt: schema.legalDocuments.publishedAt,
  publishedBy: schema.legalDocuments.publishedBy,
  effectiveAt: schema.legalDocuments.effectiveAt,
  withdrawnAt: schema.legalDocuments.withdrawnAt,
};

const toVersion = (r: Record<keyof typeof COLUMNS, unknown>): LegalVersion =>
  ({
    ...r,
    snapshot: r.snapshot ? normalizeSnapshot(r.snapshot as SubProcessorSnapshot) : null,
  }) as LegalVersion;

/** Every version, oldest first (a small platform table). */
export async function allVersions(tx: Tx, document?: LegalDocument): Promise<LegalVersion[]> {
  const t = schema.legalDocuments;
  const rows = await tx
    .select(COLUMNS)
    .from(t)
    .where(document ? eq(t.document, document) : undefined)
    .orderBy(asc(t.document), asc(t.seq));
  return rows.map(toVersion);
}

/** In effect at `now`: the latest non-withdrawn version whose effective time has come. */
export function inEffect(rows: LegalVersion[], now: Date): LegalVersion | null {
  let best: LegalVersion | null = null;
  for (const r of rows) {
    if (r.withdrawnAt || r.effectiveAt > now) continue;
    if (
      !best ||
      r.effectiveAt > best.effectiveAt ||
      (+r.effectiveAt === +best.effectiveAt && r.seq > best.seq)
    )
      best = r;
  }
  return best;
}

/** Not yet in effect and not withdrawn (one per document, D1). */
export function scheduledOf(rows: LegalVersion[], now: Date): LegalVersion | null {
  return (
    rows
      .filter((r) => !r.withdrawnAt && r.effectiveAt > now)
      .sort((a, b) => +a.effectiveAt - +b.effectiveAt)[0] ?? null
  );
}

export function statusOf(
  r: LegalVersion,
  current: LegalVersion | null,
  now: Date,
): LegalVersionStatus {
  if (r.withdrawnAt) return 'withdrawn';
  if (r.effectiveAt > now) return 'scheduled';
  return current?.id === r.id ? 'current' : 'superseded';
}

/** The Singapore day a version takes effect. */
export const effectiveOn = (r: LegalVersion) => sgtDay(r.effectiveAt);

function group(rows: LegalVersion[], now: Date): Record<LegalDocument, DocumentVersions> {
  const out = {} as Record<LegalDocument, DocumentVersions>;
  for (const document of LEGAL_DOCUMENTS) {
    const mine = rows.filter((r) => r.document === document);
    const current = inEffect(mine, now);
    if (!current) throw new Error(`no ${document} version in effect`);
    out[document] = {
      current,
      scheduled: scheduledOf(mine, now),
      history: [...mine].sort((a, b) => b.seq - a.seq),
    };
  }
  return out;
}

/** Per document at `now` (FEAT-073 §5.1). */
export async function legalVersions(
  tx: Tx,
  now: Date,
): Promise<Record<LegalDocument, DocumentVersions>> {
  return group(await allVersions(tx), now);
}

export async function versionByLabel(
  tx: Tx,
  document: LegalDocument,
  version: string,
): Promise<LegalVersion | null> {
  const t = schema.legalDocuments;
  const [r] = await tx
    .select(COLUMNS)
    .from(t)
    .where(and(eq(t.document, document), eq(t.version, version)));
  return r ? toVersion(r) : null;
}

export async function versionById(tx: Tx, id: string): Promise<LegalVersion | null> {
  const t = schema.legalDocuments;
  const [r] = await tx.select(COLUMNS).from(t).where(eq(t.id, id));
  return r ? toVersion(r) : null;
}

/** The sub-processor list in effect, and the scheduled one (FEAT-073 §5.1, D8). */
export async function effectiveSnapshot(tx: Tx, now: Date) {
  const { current, scheduled } = (await legalVersions(tx, now)).subprocessors;
  return { current, scheduled, snapshot: current.snapshot! };
}

/** The DPA in effect (its version and optional text go into the DPA PDF, D7). */
export async function effectiveDpa(tx: Tx, now: Date): Promise<LegalVersion> {
  return (await legalVersions(tx, now)).dpa.current;
}

/** The three terms in effect, for sign-up and `/auth/options`. */
export async function currentTermsVersions(
  tx: Tx,
  now: Date,
): Promise<Record<TermsDocument, LegalVersion>> {
  const v = await legalVersions(tx, now);
  return { tos: v.tos.current, aup: v.aup.current, dpa: v.dpa.current };
}
