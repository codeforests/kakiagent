import { OPS_AUDIT_ACTIONS } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import {
  ACTION_GROUPS,
  ACTION_TEXT,
  actorText,
  auditFiltersFromSearch,
  auditFiltersToSearch,
  dateRangeError,
  detailText,
} from './audit.ts';

describe('action texts', () => {
  it('has a text for every OPS_AUDIT_ACTIONS code and nothing else', () => {
    for (const a of OPS_AUDIT_ACTIONS) expect(ACTION_TEXT[a], a).toBeTruthy();
    expect(Object.keys(ACTION_TEXT).sort()).toEqual([...OPS_AUDIT_ACTIONS].sort());
  });
  it('puts every action in exactly one filter group', () => {
    expect(ACTION_GROUPS.flatMap(([, a]) => a).sort()).toEqual([...OPS_AUDIT_ACTIONS].sort());
  });
});

describe('detailText', () => {
  it('words plan changes, reasons, notes and the recovery method', () => {
    expect(detailText({ detail: { from: 'growth', to: 'pro' } })).toBe('Growth → Pro');
    expect(detailText({ detail: { from: 'growth', to: 'starter', pending: true } })).toBe(
      'Growth → Starter · Scheduled; the Owner chooses what pauses',
    );
    expect(detailText({ detail: { from: 'starter', to: 'growth', pending: false } })).toBe(
      'Starter → Growth · Scheduled change cancelled',
    );
    expect(detailText({ detail: { reason: 'security', note: 'Card testing' } })).toBe(
      'Security concern · “Card testing”',
    );
    expect(detailText({ detail: { method: 'recovery' } })).toBe('Recovery code');
    expect(detailText({ detail: { method: 'totp' } })).toBe('');
  });
  it('names the actor', () => {
    expect(actorText({ actor: 'cli', operator: null })).toBe('Command line');
    expect(
      actorText({
        actor: 'operator',
        operator: { id: '00000000-0000-4000-8000-000000000001', name: 'Op' },
      }),
    ).toBe('Op');
  });
});

describe('audit filters', () => {
  it('round-trips and drops invalid values', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const s = new URLSearchParams(
      `operator=${id}&action=tenant.suspended&tenant=${id}&from=2026-12-01&to=2026-12-03`,
    );
    const f = auditFiltersFromSearch(s);
    expect(auditFiltersToSearch(f).toString()).toBe(s.toString());
    expect(
      auditFiltersFromSearch(new URLSearchParams('operator=x&action=nope&from=1/12/2026')),
    ).toEqual({ operator: '', action: '', tenant: '', from: '', to: '' });
  });
  it('flags an end date before the start date', () => {
    expect(dateRangeError({ from: '2026-12-03', to: '2026-12-01' })).toBe(
      'End date is before start date',
    );
    expect(dateRangeError({ from: '2026-12-01', to: '2026-12-01' })).toBeNull();
    expect(dateRangeError({ from: '', to: '2026-12-01' })).toBeNull();
  });
});
