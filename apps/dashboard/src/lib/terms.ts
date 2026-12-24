import type { PrivacyDocuments, TermsAcceptBody, TermsStatus } from '@kaki/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api.ts';
import { READINESS_KEY } from './onboarding.ts';
import { formatDay } from './privacy.ts';

/**
 * Terms re-acceptance and upcoming legal changes on the dashboard (AUTH-08, GOV-07;
 * FEAT-073 ui-design SCR-APP-047, banner 5, the gate). Only the Owner accepts (D4).
 */

export const TERMS_KEY = ['terms'] as const;

type TermsDoc = TermsStatus['documents'][number];

/** The terms status of the signed-in member; shared by the shell gate, banner and Privacy. */
export function useTerms(enabled = true) {
  return useQuery({ queryKey: TERMS_KEY, queryFn: api.terms, enabled, staleTime: 60_000 });
}

/** Accept the listed versions; on success every reader refetches. */
export function useAcceptTerms() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TermsAcceptBody) => api.acceptTerms(body),
    onSuccess: (fresh) => {
      queryClient.setQueryData(TERMS_KEY, fresh);
      void queryClient.invalidateQueries({ queryKey: ['privacy-settings'] });
      void queryClient.invalidateQueries({ queryKey: READINESS_KEY });
    },
  });
}

/** The documents waiting for acceptance, in order. */
export const toAcceptOf = (t: TermsStatus | undefined) =>
  (t?.documents ?? []).filter(
    (d): d is TermsDoc & { toAccept: NonNullable<TermsDoc['toAccept']> } => d.toAccept !== null,
  );

/** The body that accepts exactly what the member read. */
export const acceptBodyOf = (t: TermsStatus | undefined): TermsAcceptBody => ({
  versions: toAcceptOf(t).map((d) => ({ document: d.document, version: d.toAccept.version })),
});

/** The Owner is stopped until they accept (a material version in effect, not accepted). */
export const gateShows = (t: TermsStatus | undefined) =>
  !!t?.canAccept && t.documents.some((d) => d.state === 'required');

/** The banner's date: the earliest change still waiting during the notice; null otherwise. */
export function bannerDate(t: TermsStatus | undefined): string | null {
  if (!t?.canAccept || gateShows(t)) return null;
  const due = t.documents
    .filter((d) => d.state === 'due' && d.toAccept)
    .map((d) => d.toAccept!.effectiveOn)
    .sort();
  return due[0] ?? null;
}

/** "A", "A and B", "A, B and C". */
export function listText(items: string[]) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** "I have read and accept the Terms of Service and Acceptable Use Policy". */
export const acceptLabel = (t: TermsStatus | undefined) =>
  `I have read and accept the ${listText(toAcceptOf(t).map((d) => d.title))}`;

/** The row's accepted line. */
export const acceptedText = (d: TermsDoc) =>
  d.accepted
    ? `Version ${d.accepted.version} · accepted ${formatDay(d.accepted.acceptedAt)}`
    : 'Not accepted yet';

/** The row's badge: none when up to date. */
export function termsBadge(d: TermsDoc): { tone: 'warning' | 'danger'; text: string } | null {
  if (d.state === 'due' && d.toAccept)
    return { tone: 'warning', text: `Accept by ${formatDay(d.toAccept.effectiveOn)}` };
  if (d.state === 'required') return { tone: 'danger', text: 'Acceptance needed' };
  return null;
}

/** "New version 2027-01-25, takes effect 25 Jan 2027: {summary}". */
export const newVersionText = (d: TermsDoc) =>
  d.toAccept
    ? `New version ${d.toAccept.version}, takes effect ${formatDay(d.toAccept.effectiveOn)}: ${d.toAccept.summary}`
    : '';

/** The public page of one version (opens in a new tab). */
export const readHref = (document: string, version: string) =>
  `/legal/${document}?version=${encodeURIComponent(version)}`;

/** The gate's lede date: the latest effective date of what is required. */
export const gateDate = (t: TermsStatus | undefined) =>
  formatDay(
    (t?.documents ?? [])
      .filter((d) => d.state === 'required' && d.toAccept)
      .map((d) => d.toAccept!.effectiveOn)
      .sort()
      .at(-1) ?? '',
  );

export const ACCEPTED_TEXT = 'Thanks. The updated terms are accepted.';
export const TERMS_CHANGED_TEXT = 'The terms changed while you were reading. Review them again.';
export const isTermsChanged = (err: unknown) =>
  err instanceof ApiError && err.code === 'terms_changed';

/** Documents' upcoming alert body: "adds X; moves Y to Z; removes W". */
export function upcomingText(u: NonNullable<PrivacyDocuments['upcoming']>) {
  const parts: string[] = [];
  if (u.diff.added.length) parts.push(`adds ${listText(u.diff.added)}`);
  for (const c of u.diff.changed) {
    const next = u.subProcessors.find((s) => s.name === c.name);
    if (c.fields.includes('location') && next) parts.push(`moves ${c.name} to ${next.location}`);
    else parts.push(`changes how ${c.name} is used`);
  }
  if (u.diff.removed.length) parts.push(`removes ${listText(u.diff.removed)}`);
  if (u.diff.transfersChanged) parts.push('changes where data is processed outside Singapore');
  return parts.join('; ');
}

const DOC_TITLE: Record<string, string> = {
  tos: 'Terms of Service',
  aup: 'Acceptable Use Policy',
  dpa: 'Data Processing Agreement',
  subprocessors: 'Sub-processor list',
};

/** Audit text for `legal.notified` from its codes (D5). */
export function legalNotifiedText(p: Record<string, unknown>): string | null {
  const title = typeof p.document === 'string' ? DOC_TITLE[p.document] : undefined;
  if (!title || typeof p.version !== 'string') return null;
  return p.kind === 'withdrawn'
    ? `Withdrawal notice emailed: ${title} version ${p.version}`
    : `Legal notice emailed: ${title} version ${p.version}`;
}

/** Paragraphs of a plain-text body, split on blank lines (D7). */
export const paragraphs = (body: string) =>
  body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
