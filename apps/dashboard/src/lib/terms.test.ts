import type { TermsStatus } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from './api.ts';
import { legalNotifiedText } from './terms.ts';
import { eventText } from './audit.ts';
import {
  acceptBodyOf,
  acceptLabel,
  acceptedText,
  bannerDate,
  gateDate,
  gateShows,
  isTermsChanged,
  newVersionText,
  paragraphs,
  readHref,
  termsBadge,
  toAcceptOf,
  upcomingText,
} from './terms.ts';

type Doc = TermsStatus['documents'][number];
const doc = (d: Partial<Doc> & Pick<Doc, 'document' | 'title'>): Doc => ({
  state: 'ok',
  accepted: { version: '2026-10-19', acceptedAt: '2026-10-20T02:00:00Z' },
  current: { version: '2026-10-19', effectiveOn: '2026-10-19' },
  toAccept: null,
  ...d,
});
const status = (docs: Doc[], canAccept = true): TermsStatus => ({
  documents: docs,
  subProcessorChange: null,
  canAccept,
});
const tosDue = doc({
  document: 'tos',
  title: 'Terms of Service',
  state: 'due',
  toAccept: { version: '2027-01-25', effectiveOn: '2027-01-25', summary: 'Clearer refunds.' },
});
const aupRequired = doc({
  document: 'aup',
  title: 'Acceptable Use Policy',
  state: 'required',
  toAccept: { version: '2026-12-01', effectiveOn: '2026-12-01', summary: 'New limits.' },
});
const dpaOk = doc({ document: 'dpa', title: 'Data Processing Agreement' });

describe('terms rules', () => {
  it('lists what to accept and builds the body', () => {
    const t = status([tosDue, aupRequired, dpaOk]);
    expect(toAcceptOf(t).map((d) => d.document)).toEqual(['tos', 'aup']);
    expect(acceptBodyOf(t)).toEqual({
      versions: [
        { document: 'tos', version: '2027-01-25' },
        { document: 'aup', version: '2026-12-01' },
      ],
    });
    expect(acceptLabel(t)).toBe(
      'I have read and accept the Terms of Service and Acceptable Use Policy',
    );
  });

  it('gates only the Owner with a required document (D4)', () => {
    expect(gateShows(status([aupRequired]))).toBe(true);
    expect(gateShows(status([aupRequired], false))).toBe(false);
    expect(gateShows(status([tosDue]))).toBe(false);
    expect(gateShows(undefined)).toBe(false);
    expect(gateDate(status([aupRequired]))).toBe('1 Dec 2026');
  });

  it('shows the banner during the notice, never with the gate', () => {
    expect(bannerDate(status([tosDue]))).toBe('2027-01-25');
    expect(bannerDate(status([tosDue], false))).toBeNull();
    expect(bannerDate(status([tosDue, aupRequired]))).toBeNull();
    expect(bannerDate(status([dpaOk]))).toBeNull();
  });

  it('words the rows', () => {
    expect(acceptedText(dpaOk)).toBe('Version 2026-10-19 · accepted 20 Oct 2026');
    expect(acceptedText(doc({ document: 'dpa', title: 'D', accepted: null }))).toBe(
      'Not accepted yet',
    );
    expect(termsBadge(tosDue)).toEqual({ tone: 'warning', text: 'Accept by 25 Jan 2027' });
    expect(termsBadge(aupRequired)).toEqual({ tone: 'danger', text: 'Acceptance needed' });
    expect(termsBadge(dpaOk)).toBeNull();
    expect(newVersionText(tosDue)).toBe(
      'New version 2027-01-25, takes effect 25 Jan 2027: Clearer refunds.',
    );
    expect(readHref('tos', '2027-01-25')).toBe('/legal/tos?version=2027-01-25');
  });

  it('recognises terms_changed', () => {
    expect(isTermsChanged(new ApiError(409, 'terms_changed', 'x'))).toBe(true);
    expect(isTermsChanged(new ApiError(409, 'other', 'x'))).toBe(false);
  });

  it('describes upcoming sub-processor changes', () => {
    const sp = (name: string, location: string) => ({
      name,
      service: 's',
      purpose: 'p',
      location,
      dataAtRest: false,
    });
    expect(
      upcomingText({
        version: 'v2',
        effectiveOn: '2027-02-01',
        diff: {
          added: ['Acme Mail'],
          removed: ['Old Co'],
          changed: [{ name: 'Cohere', fields: ['location'] }],
          transfersChanged: false,
          needsNotice: true,
        },
        subProcessors: [sp('Acme Mail', 'Singapore'), sp('Cohere', 'Japan')],
        transfers: [],
      }),
    ).toBe('adds Acme Mail; moves Cohere to Japan; removes Old Co');
  });

  it('gives audit texts from codes', () => {
    expect(legalNotifiedText({ document: 'tos', version: '2027-01-25', kind: 'notice' })).toBe(
      'Legal notice emailed: Terms of Service version 2027-01-25',
    );
    expect(legalNotifiedText({ document: 'subprocessors', version: 'v2', kind: 'withdrawn' })).toBe(
      'Withdrawal notice emailed: Sub-processor list version v2',
    );
    expect(legalNotifiedText({ document: 'x', version: 'v' })).toBeNull();
    expect(eventText('legal.notified', { document: 'aup', version: 'v3', kind: 'notice' })).toBe(
      'Legal notice emailed: Acceptable Use Policy version v3',
    );
    expect(eventText('terms.accepted', { tos: '2027-01-25', reason: 'reaccept' })).toBe(
      'Accepted updated terms',
    );
    expect(eventText('terms.accepted', { tos: '2026-10-19' })).toBe('Terms accepted');
  });

  it('splits paragraphs on blank lines', () => {
    expect(paragraphs('a\n\n\nb\nc')).toEqual(['a', 'b\nc']);
  });
});
