import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { registrySnapshot, snapshotDiff, snapshotsEqual } from './diff.js';
import { renderLegalNotice, renderLegalWithdrawal } from './notice.js';
import { addDays, earliestEffective, effectiveAtOf, needsNotice, sgtDay } from './rules.js';
import { inEffect, scheduledOf, statusOf, type LegalVersion } from './versions.js';

const SG = 'Singapore (AWS ap-southeast-1)';
const base = () => registrySnapshot();

describe('snapshotDiff (FEAT-073 §3, AC-3)', () => {
  it('the 0071 seed is the code registry', () => {
    const sql = readFileSync(
      fileURLToPath(new URL('../../../db/drizzle/0071_legal_documents.sql', import.meta.url)),
      'utf8',
    );
    const json = sql.match(/\$json\$(.*)\$json\$/)![1]!;
    expect(snapshotsEqual(JSON.parse(json), registrySnapshot())).toBe(true);
  });

  it('nothing changed', () => {
    expect(snapshotDiff(base(), base())).toEqual({
      added: [],
      removed: [],
      changed: [],
      transfersChanged: false,
      needsNotice: false,
    });
  });

  it('an added sub-processor needs notice', () => {
    const next = base();
    next.subProcessors.push({
      name: 'New Co',
      service: 'SMS',
      purpose: 'Texts',
      location: SG,
      dataAtRest: false,
    });
    const d = snapshotDiff(base(), next);
    expect(d.added).toEqual(['New Co']);
    expect(d.needsNotice).toBe(true);
  });

  it('a removal or a wording change needs no notice', () => {
    const next = base();
    next.subProcessors.pop();
    next.subProcessors[0]!.purpose = 'Runs the service';
    const d = snapshotDiff(base(), next);
    expect(d.removed).toHaveLength(1);
    expect(d.changed).toEqual([{ name: next.subProcessors[0]!.name, fields: ['purpose'] }]);
    expect(d.needsNotice).toBe(false);
  });

  it('a location or data-at-rest change needs notice', () => {
    const moved = base();
    moved.subProcessors[2]!.location = 'Tokyo';
    expect(snapshotDiff(base(), moved).needsNotice).toBe(true);
    const stored = base();
    stored.subProcessors[3]!.dataAtRest = true;
    const d = snapshotDiff(base(), stored);
    expect(d.changed[0]!.fields).toEqual(['dataAtRest']);
    expect(d.needsNotice).toBe(true);
  });

  it('a new transfer destination needs notice; a safeguard wording change does not', () => {
    const wording = base();
    wording.transfers[0]!.safeguard = 'AWS terms';
    expect(snapshotDiff(base(), wording)).toMatchObject({
      transfersChanged: true,
      needsNotice: false,
    });
    const moved = base();
    moved.transfers[0]!.to = 'Tokyo';
    expect(snapshotDiff(base(), moved).needsNotice).toBe(true);
  });
});

describe('date rules (FEAT-073 §5.1, D3)', () => {
  // 23:30 on 24 Dec in Singapore is still 24 Dec there, 15:30 UTC.
  const now = new Date('2026-12-24T15:30:00Z');

  it('works in Singapore days', () => {
    expect(sgtDay(now)).toBe('2026-12-24');
    expect(sgtDay(new Date('2026-12-24T16:00:00Z'))).toBe('2026-12-25');
    expect(addDays('2026-12-24', 30)).toBe('2027-01-23');
  });

  it('notice versions wait 30 days; others may start today, at once', () => {
    expect(earliestEffective(now, true)).toBe('2027-01-23');
    expect(earliestEffective(now, false)).toBe('2026-12-24');
    expect(effectiveAtOf('2026-12-24', now)).toEqual(now);
    expect(effectiveAtOf('2027-01-23', now).toISOString()).toBe('2027-01-22T16:00:00.000Z');
  });

  it('terms need notice when material; the list when its diff says so', () => {
    expect(needsNotice('tos', true, null)).toBe(true);
    expect(needsNotice('dpa', false, null)).toBe(false);
    const d = snapshotDiff(base(), base());
    expect(needsNotice('subprocessors', false, { ...d, needsNotice: true })).toBe(true);
    expect(needsNotice('subprocessors', false, d)).toBe(false);
  });
});

describe('versions in effect (FEAT-073 §5.1)', () => {
  const v = (seq: number, effective: string, withdrawn = false) =>
    ({
      id: `id${seq}`,
      seq,
      effectiveAt: new Date(effective),
      withdrawnAt: withdrawn ? new Date('2026-12-01T00:00:00Z') : null,
    }) as LegalVersion;
  const now = new Date('2026-12-24T00:00:00Z');
  const rows = [
    v(1, '2026-10-20T00:00:00Z'),
    v(2, '2026-12-01T00:00:00Z'),
    v(3, '2027-02-01T00:00:00Z'),
  ];

  it('picks the latest started, non-withdrawn version and the scheduled one', () => {
    expect(inEffect(rows, now)?.seq).toBe(2);
    expect(scheduledOf(rows, now)?.seq).toBe(3);
    expect(statusOf(rows[0]!, rows[1]!, now)).toBe('superseded');
    expect(statusOf(rows[1]!, rows[1]!, now)).toBe('current');
    expect(statusOf(rows[2]!, rows[1]!, now)).toBe('scheduled');
    const withdrawn = [rows[0]!, v(2, '2027-01-01T00:00:00Z', true)];
    expect(inEffect(withdrawn, new Date('2027-01-02T00:00:00Z'))?.seq).toBe(1);
    expect(scheduledOf(withdrawn, now)).toBeNull();
    expect(statusOf(withdrawn[1]!, withdrawn[0]!, now)).toBe('withdrawn');
  });
});

describe('legal notices (FEAT-073 §5.1)', () => {
  it('terms: version, date, summary, link and the Owner step; no tenant data', () => {
    const n = renderLegalNotice({
      document: 'tos',
      title: 'Terms of Service',
      version: 'v2',
      effectiveOn: '2027-01-23',
      summary: 'Clearer refund terms.',
      diff: null,
      snapshot: null,
      appUrl: 'https://app.kakiagent.test/',
      supportEmail: null,
    });
    expect(n.subject).toBe("We're updating our Terms of Service (from 23 Jan 2027)");
    expect(n.text).toContain('Version v2 takes effect on 23 Jan 2027.');
    expect(n.text).toContain('Clearer refund terms.');
    expect(n.text).toContain('https://app.kakiagent.test/legal/tos?version=v2');
    expect(n.text).toContain('Owner needs to accept it');
  });

  it('sub-processors: the added names with service and location, and where to object', () => {
    const next = base();
    next.subProcessors.push({
      name: 'New Co',
      service: 'SMS',
      purpose: 'Sends texts',
      location: 'Tokyo, Japan',
      dataAtRest: false,
    });
    const n = renderLegalNotice({
      document: 'subprocessors',
      title: 'Sub-processors and transfers',
      version: '2027-01-23',
      effectiveOn: '2027-01-23',
      summary: 'Adds an SMS provider.',
      diff: snapshotDiff(base(), next),
      snapshot: next,
      appUrl: 'https://app.kakiagent.test',
      supportEmail: 'support@kakiagent.test',
    });
    expect(n.text).toContain('- New Co: SMS (Sends texts), Tokyo, Japan');
    expect(n.text).toContain('reply to support@kakiagent.test before 23 Jan 2027');
    expect(
      renderLegalWithdrawal({
        document: 'subprocessors',
        title: 'x',
        version: '2027-01-23',
        effectiveOn: '2027-01-23',
      }),
    ).toContain("We've cancelled the sub-processor change");
  });
});
