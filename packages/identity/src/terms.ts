import { currentTermsVersions, termsInForce } from '@kaki/governance';
import { schema, type Tx } from '@kaki/db';

export type TermsDocument = (typeof schema.TERMS_DOCUMENTS)[number];

export const TERMS_DOCUMENTS = schema.TERMS_DOCUMENTS;

/**
 * The documents a new Owner accepts (AUTH-08) at the versions in effect at `now`, read from
 * the published versions (FEAT-073 §5.2; FEAT-005 D9's constants are gone). Any zone.
 */
export async function currentTerms(
  tx: Tx,
  now: Date,
): Promise<Record<TermsDocument, { title: string; version: string }>> {
  const v = await currentTermsVersions(tx, now);
  return {
    tos: { title: v.tos.title, version: v.tos.version },
    aup: { title: v.aup.title, version: v.aup.version },
    dpa: { title: v.dpa.title, version: v.dpa.version },
  };
}

/** True when every document's accepted version is the one in effect at `now`. */
export async function termsAreCurrent(
  tx: Tx,
  accepted: Record<TermsDocument, string>,
  now: Date,
): Promise<boolean> {
  const current = await currentTerms(tx, now);
  return TERMS_DOCUMENTS.every((d) => accepted[d] === current[d].version);
}

/**
 * True when no document needs re-acceptance at `now` (ONB-09 `terms`, AUTH-08; FEAT-035
 * §5.1, FEAT-073 AC-6): every material version in effect is covered by an acceptance of it or
 * a later version. Dashboard zone.
 */
export function termsAccepted(tx: Tx, tenantId: string, now: Date): Promise<boolean> {
  return termsInForce(tx, tenantId, now);
}
