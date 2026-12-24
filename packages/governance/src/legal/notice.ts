import type { LegalDocument, SnapshotDiff, SubProcessorSnapshot } from '@kaki/contracts';
import { dayText } from './rules.js';

/** What a legal notice says (FEAT-073 §5.1); no tenant data, English only (D7). */
export interface LegalNoticeInput {
  document: LegalDocument;
  title: string;
  version: string;
  /** YYYY-MM-DD (SGT). */
  effectiveOn: string;
  summary: string;
  /** Sub-processor versions: the change and the new list. */
  diff: SnapshotDiff | null;
  snapshot: SubProcessorSnapshot | null;
  /** The dashboard origin, no trailing slash. */
  appUrl: string;
  /** Where objections go; required for sub-processor notices. */
  supportEmail: string | null;
}

export interface RenderedNotice {
  subject: string;
  text: string;
}

const trim = (u: string) => u.replace(/\/+$/, '');

/** The notice emailed at publish (D3, D5): plain text, frozen into the version row. */
export function renderLegalNotice(input: LegalNoticeInput): RenderedNotice {
  const when = dayText(input.effectiveOn);
  const app = trim(input.appUrl);
  if (input.document !== 'subprocessors') {
    return {
      subject: `We're updating our ${input.title} (from ${when})`,
      text: [
        `We're updating our ${input.title}. Version ${input.version} takes effect on ${when}.`,
        `What's changing: ${input.summary}`,
        `Read it: ${app}/legal/${input.document}?version=${encodeURIComponent(input.version)}`,
        "Your business's Owner needs to accept it in Settings > Privacy and data. Your assistant keeps working either way.",
      ].join('\n\n'),
    };
  }
  const diff = input.diff;
  const list = input.snapshot?.subProcessors ?? [];
  const added = (diff?.added ?? []).map((name) => {
    const s = list.find((x) => x.name === name);
    return s ? `- ${s.name}: ${s.service} (${s.purpose}), ${s.location}` : `- ${name}`;
  });
  const moved = (diff?.changed ?? [])
    .filter((c) => c.fields.includes('location') || c.fields.includes('dataAtRest'))
    .map((c) => {
      const s = list.find((x) => x.name === c.name);
      return s
        ? `- ${s.name}: now ${s.location}${s.dataAtRest ? ', stores data' : ''}`
        : `- ${c.name}`;
    });
  const parts = [
    `We're changing the sub-processors that handle your business's data. The new list (version ${input.version}) takes effect on ${when}.`,
    `What's changing: ${input.summary}`,
  ];
  if (added.length > 0) parts.push(`New sub-processors:\n${added.join('\n')}`);
  if (moved.length > 0) parts.push(`Changed locations:\n${moved.join('\n')}`);
  parts.push(`See the full list in Settings > Privacy and data: ${app}/settings/privacy`);
  parts.push(`If you object, reply to ${input.supportEmail ?? ''} before ${when}.`);
  return { subject: `Changes to our sub-processors from ${when}`, text: parts.join('\n\n') };
}

/** The email sent to tenants already told when a scheduled version is withdrawn (D5). */
export function renderLegalWithdrawal(
  input: Pick<LegalNoticeInput, 'document' | 'title' | 'version' | 'effectiveOn'>,
): string {
  const what =
    input.document === 'subprocessors'
      ? `the sub-processor change (version ${input.version})`
      : `version ${input.version} of our ${input.title}`;
  return [
    `We've cancelled ${what} that we told you would take effect on ${dayText(input.effectiveOn)}.`,
    "Nothing changes for your business and you don't need to do anything. The current version stays in effect.",
  ].join('\n\n');
}
