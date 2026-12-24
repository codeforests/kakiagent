import {
  INCIDENT_DATA_CATEGORIES,
  INCIDENT_EVENT_KINDS,
  INCIDENT_NOTICE_MISSING,
  INCIDENT_SOURCES,
  INCIDENT_STATUSES,
  INCIDENT_TENANT_STATES,
  type OpsIncidentNotice,
  type OpsIncidentTenant,
} from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import {
  CATEGORY_TEXT,
  MISSING_TEXT,
  SOURCE_TEXT,
  STATUS_TEXT,
  TENANT_STATE_TEXT,
  closeErrorText,
  dueLines,
  eventText,
  filterFromSearch,
  fromSgtInput,
  individualsText,
  missingText,
  nextDueText,
  noticeAction,
  noticeErrorText,
  noticeSentText,
  recipientsText,
  statusText,
  tenantDueText,
  tenantsText,
  toSgtInput,
} from './incidents.ts';

const OP = { id: 'a5d7b0b8-1d0e-4c55-9d2b-0c3b5c1e6f01', name: 'Mei' };
const notice = (patch: Partial<OpsIncidentNotice> = {}): OpsIncidentNotice => ({
  id: 'c0c0c0c0-0000-4000-8000-000000000001',
  kind: 'initial',
  queuedAt: '2026-12-24T07:00:00.000Z',
  queuedBy: OP,
  sentAt: null,
  recipients: null,
  attempts: 0,
  failedAt: null,
  ...patch,
});
const tenant = (patch: Partial<OpsIncidentTenant> = {}): OpsIncidentTenant => ({
  tenant: { id: 'b0b0b0b0-0000-4000-8000-000000000001', name: 'Kaki Bakery' },
  state: 'affected',
  addedAt: '2026-12-24T05:00:00.000Z',
  confirmedAt: '2026-12-24T06:05:00.000Z',
  dueAt: '2026-12-25T06:05:00.000Z',
  individuals: 120,
  overdue: false,
  notices: [],
  ...patch,
});
const BEFORE = new Date('2026-12-24T10:00:00.000Z');
const AFTER = new Date('2026-12-25T07:00:00.000Z');

describe('incident texts (SCR-OPS-007)', () => {
  it('has a text for every code', () => {
    for (const s of INCIDENT_STATUSES) expect(STATUS_TEXT[s]).not.toBe('');
    for (const s of INCIDENT_SOURCES) expect(SOURCE_TEXT[s]).not.toBe('');
    for (const c of INCIDENT_DATA_CATEGORIES) expect(CATEGORY_TEXT[c]).not.toBe('');
    for (const t of INCIDENT_TENANT_STATES) expect(TENANT_STATE_TEXT[t]).not.toBe('');
    for (const m of INCIDENT_NOTICE_MISSING) expect(MISSING_TEXT[m]).not.toBe('');
    for (const k of INCIDENT_EVENT_KINDS) expect(eventText({ kind: k, tenant: null })).not.toBe('');
  });

  it('names the closing outcome in the status', () => {
    expect(statusText({ status: 'assessing', outcome: null })).toBe('Assessing');
    expect(statusText({ status: 'closed', outcome: 'breach' })).toBe('Closed: breach');
    expect(statusText({ status: 'closed', outcome: 'not_breach' })).toBe('Closed: not a breach');
  });

  it('says when the next notice is due, or since when it is overdue', () => {
    expect(nextDueText(null, BEFORE)).toEqual({ text: '—', overdue: false });
    expect(nextDueText('2026-12-25T06:05:00.000Z', BEFORE)).toEqual({
      text: 'by 25 Dec, 14:05',
      overdue: false,
    });
    expect(nextDueText('2026-12-25T06:05:00.000Z', AFTER)).toEqual({
      text: 'Overdue since 25 Dec, 14:05',
      overdue: true,
    });
  });

  it('summarises businesses, people and recipients', () => {
    expect(tenantsText({ total: 3, affected: 2, notified: 1, overdue: 0 })).toBe(
      '2 affected of 3 · 1 notified',
    );
    expect(tenantsText({ total: 0, affected: 0, notified: 0, overdue: 0 })).toBe('None yet');
    expect(individualsText(1200)).toBe('about 1,200');
    expect(individualsText(null)).toBe('Still being assessed');
    expect(recipientsText(3)).toBe('3 people');
    expect(recipientsText(1)).toBe('1 person');
  });

  it('lists what a notice still lacks', () => {
    expect(missingText([])).toBeNull();
    expect(missingText(['cause', 'harm'])).toBe(
      'Still being assessed: cause, likely impact. You can send now and follow with an update.',
    );
  });

  it('names the timeline events with the business', () => {
    expect(eventText({ kind: 'tenant_affected', tenant: { id: OP.id, name: 'Kaki Bakery' } })).toBe(
      'Marked Kaki Bakery affected',
    );
    expect(eventText({ kind: 'status_changed', tenant: null })).toBe('Status changed');
  });

  it('names the refusals the dialogs explain', () => {
    expect(noticeErrorText('notice_pending')).toBe(
      'A notice to this business is still being sent.',
    );
    expect(noticeErrorText('no_support_email')).toMatch(/support email/);
    expect(noticeErrorText('error')).toBeNull();
    expect(closeErrorText('tenants_pending')).toMatch(/needs a sent notice/);
    expect(closeErrorText('tenants_affected')).toMatch(/not a breach/);
    expect(closeErrorText('stale')).toBeNull();
  });
});

describe('notices and due rules', () => {
  it('offers Notify, then Send update once an initial is sent, and holds while one is sending', () => {
    expect(noticeAction(tenant({ state: 'possible' }))).toBeNull();
    expect(noticeAction(tenant())).toMatchObject({
      kind: 'initial',
      label: 'Notify',
      pending: null,
    });
    const queued = notice();
    expect(noticeAction(tenant({ notices: [queued] }))?.pending).toEqual(queued);
    const sent = notice({ sentAt: '2026-12-24T07:01:00.000Z', recipients: 3, attempts: 1 });
    expect(noticeAction(tenant({ notices: [sent] }))).toMatchObject({
      kind: 'update',
      label: 'Send update',
      pending: null,
    });
    // A failed initial can be queued again (handoff): still Notify, not pending.
    const failed = notice({ attempts: 12, failedAt: '2026-12-25T07:00:00.000Z' });
    expect(noticeAction(tenant({ notices: [failed] }))).toMatchObject({
      kind: 'initial',
      pending: null,
    });
  });

  it('shows the Sent cell for sent, sending and failed notices', () => {
    expect(noticeSentText(notice({ sentAt: '2026-12-24T07:01:00.000Z' })).text).toBe(
      '24 Dec 2026, 3:01 pm',
    );
    expect(noticeSentText(notice({ attempts: 2 }))).toEqual({
      text: 'Sending, attempt 2',
      failed: false,
    });
    expect(noticeSentText(notice({ attempts: 12, failedAt: '2026-12-25T07:00:00.000Z' }))).toEqual({
      text: 'Failed after 24 hours',
      failed: true,
    });
  });

  it('lists due businesses earliest first, and drops notified ones', () => {
    const later = tenant({
      tenant: { id: 'b0b0b0b0-0000-4000-8000-000000000002', name: 'Second' },
      dueAt: '2026-12-25T09:00:00.000Z',
    });
    const notified = tenant({
      tenant: { id: 'b0b0b0b0-0000-4000-8000-000000000003', name: 'Done' },
      notices: [notice({ sentAt: '2026-12-24T07:01:00.000Z' })],
    });
    expect(dueLines({ tenants: [later, tenant(), notified] }, AFTER)).toEqual([
      {
        id: tenant().tenant.id,
        overdue: true,
        text: 'Overdue: Kaki Bakery was due by 25 Dec, 14:05',
      },
      { id: later.tenant.id, overdue: false, text: 'Notify Second by 25 Dec, 17:00' },
    ]);
    expect(tenantDueText(notified, AFTER).text).toBe('Notified');
    expect(tenantDueText(tenant({ state: 'possible', dueAt: null }), AFTER).text).toBe('—');
  });
});

describe('filters and SGT inputs', () => {
  it('reads the status filter, defaulting to Open', () => {
    expect(filterFromSearch(new URLSearchParams('status=closed'))).toBe('closed');
    expect(filterFromSearch(new URLSearchParams('status=nope'))).toBe('open');
    expect(filterFromSearch(new URLSearchParams())).toBe('open');
  });

  it('round-trips datetime-local values in Singapore time', () => {
    expect(toSgtInput('2026-12-24T16:30:00.000Z')).toBe('2026-12-25T00:30');
    expect(fromSgtInput('2026-12-25T00:30')).toBe('2026-12-24T16:30:00.000Z');
    expect(fromSgtInput('')).toBeNull();
    expect(fromSgtInput('2026-13-45T99:99')).toBeNull();
  });
});
