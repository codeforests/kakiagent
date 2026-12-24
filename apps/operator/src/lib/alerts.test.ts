import { OPS_ALERT_KINDS, type OpsAlert } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import {
  KIND_TEXT,
  alertDetailText,
  alertIncidentId,
  alertFiltersFromSearch,
  alertFiltersToSearch,
  alertStatusText,
  focusAfterAcknowledge,
} from './alerts.ts';

const detail = (d: OpsAlert['detail']) => alertDetailText({ detail: d });

describe('alert texts (SCR-OPS-006)', () => {
  it('has a kind text for every kind', () => {
    for (const k of OPS_ALERT_KINDS) expect(KIND_TEXT[k].trim()).not.toBe('');
  });

  it('describes a spend spike against its baseline, or as a new tenant', () => {
    const spike = {
      kind: 'spend_spike',
      day: '2026-12-23',
      todayUsd: 4.12,
      averageUsd: 1.21,
      ratio: 3.4,
      baselineDays: 30,
    } as const;
    expect(detail(spike)).toBe('US$4.12 today, 3.4× the daily average of US$1.21 over 30 days');
    expect(detail({ ...spike, ratio: 3.01, baselineDays: 12 })).toBe(
      'US$4.12 today, 3× the daily average of US$1.21 over 12 days',
    );
    expect(detail({ ...spike, todayUsd: 5.2, ratio: null, baselineDays: 3 })).toBe(
      'US$5.20 today, new tenant (under 7 days)',
    );
  });

  it('describes the limit and automation flags with the hour', () => {
    expect(detail({ kind: 'conversation_limit', hour: '2026-12-23T14', refused: 3 })).toBe(
      '3 new chats refused in the hour from 14:00',
    );
    expect(detail({ kind: 'message_limit', hour: '2026-12-23T09', refused: 10, visitors: 1 })).toBe(
      '10 messages refused from 1 visitor in the hour from 09:00',
    );
    expect(detail({ kind: 'automation_suspect', hour: '2026-12-23T23', conversations: 20 })).toBe(
      '20 chats without normal browser activity in the hour from 23:00. Not blocked.',
    );
  });

  it('describes incident notice alerts and links them to their incident (FEAT-072)', () => {
    const id = '8c1f3f3e-2c55-4b5e-9a45-2f3e8b9d1a01';
    const due = {
      kind: 'incident_notice_due',
      incidentId: id,
      ref: 'INC-2026-003',
      confirmedAt: '2026-12-24T06:05:00.000Z',
      dueAt: '2026-12-25T06:05:00.000Z',
    } as const;
    expect(detail(due)).toBe('INC-2026-003: notice to this business is due by 25 Dec, 14:05');
    const failed = {
      kind: 'incident_notice_failed',
      incidentId: id,
      ref: 'INC-2026-003',
      attempts: 12,
    } as const;
    expect(detail(failed)).toBe("INC-2026-003: notice couldn't be delivered after 12 attempts");
    expect(alertIncidentId({ detail: due })).toBe(id);
    expect(alertIncidentId({ detail: failed })).toBe(id);
    expect(
      alertIncidentId({
        detail: { kind: 'automation_suspect', hour: '2026-12-23T14', conversations: 3 },
      }),
    ).toBeNull();
  });

  it('says who acknowledged and when', () => {
    expect(alertStatusText({ acknowledged: null })).toBe('Open');
    expect(
      alertStatusText({
        acknowledged: {
          at: '2026-12-23T06:05:00.000Z',
          by: { id: '00000000-0000-4000-8000-000000000001', name: 'Mei' },
        },
      }),
    ).toBe('Acknowledged by Mei, 23 Dec 2026, 2:05 pm');
  });
});

describe('alert filters and focus', () => {
  const tenant = '00000000-0000-4000-8000-0000000000aa';

  it('reads known values from the URL and drops the rest', () => {
    expect(alertFiltersFromSearch(new URLSearchParams())).toEqual({
      state: 'open',
      kind: '',
      tenant: '',
    });
    expect(
      alertFiltersFromSearch(new URLSearchParams(`state=all&kind=message_limit&tenant=${tenant}`)),
    ).toEqual({ state: 'all', kind: 'message_limit', tenant });
    expect(alertFiltersFromSearch(new URLSearchParams('state=closed&kind=nope&tenant=x'))).toEqual({
      state: 'open',
      kind: '',
      tenant: '',
    });
  });

  it('writes only what differs from the defaults', () => {
    expect(alertFiltersToSearch({ state: 'open', kind: '', tenant: '' }).toString()).toBe('');
    expect(
      alertFiltersToSearch({ state: 'acknowledged', kind: 'spend_spike', tenant }).toString(),
    ).toBe(`state=acknowledged&kind=spend_spike&tenant=${tenant}`);
  });

  it('moves focus to the next open row, else the previous, else the caption', () => {
    expect(focusAfterAcknowledge(['a', 'b', 'c'], 'b')).toBe('c');
    expect(focusAfterAcknowledge(['a', 'b', 'c'], 'c')).toBe('b');
    expect(focusAfterAcknowledge(['a'], 'a')).toBeNull();
  });
});
