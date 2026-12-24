import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  INCIDENT_DATA_CATEGORIES,
  INCIDENT_EVENT_KINDS,
  INCIDENT_NOTICE_KINDS,
  INCIDENT_OUTCOMES,
  INCIDENT_SOURCES,
  INCIDENT_STATUSES,
  INCIDENT_TENANT_STATES,
  OPS_ALERT_KINDS,
  OPS_AUDIT_ACTIONS,
  OpsAlert,
  OpsIncidentCreate,
  OpsIncidentStatusBody,
  OpsIncidentTenantBody,
  OpsIncidentUpdate,
} from './index.js';

const migration = readFileSync(
  fileURLToPath(new URL('../../db/drizzle/0070_security_incidents.sql', import.meta.url)),
  'utf8',
);
const list = (constraint: string) => {
  const m = migration.match(new RegExp(`"${constraint}" CHECK \\(([^\\n]*)`));
  return [...(m?.[1] ?? '').matchAll(/'([a-z_.]+)'/g)].map((x) => x[1]);
};

describe('security incident contracts (FEAT-072 §3)', () => {
  it('mirrors the 0070 checks', () => {
    expect(list('incidents_status_ck')).toEqual([...INCIDENT_STATUSES]);
    expect(list('incidents_outcome_ck')).toEqual([...INCIDENT_OUTCOMES]);
    expect(list('incidents_source_ck')).toEqual([...INCIDENT_SOURCES]);
    expect(list('incidents_categories_ck')).toEqual([...INCIDENT_DATA_CATEGORIES]);
    expect(list('incident_tenants_state_ck')).toEqual([...INCIDENT_TENANT_STATES]);
    expect(list('incident_notices_kind_ck')).toEqual([...INCIDENT_NOTICE_KINDS]);
    expect(list('incident_events_kind_ck')).toEqual([...INCIDENT_EVENT_KINDS]);
    expect(list('operator_alerts_kind_ck')).toEqual([...OPS_ALERT_KINDS]);
    // FEAT-073's 0071 widens it with the `legal.*` actions (legal.test.ts).
    expect(list('operator_audit_action_ck')).toEqual(
      OPS_AUDIT_ACTIONS.filter((a) => !a.startsWith('legal.')),
    );
  });

  it('bodies: trimmed text, occurred order, closing needs outcome and note', () => {
    const now = '2026-12-24T10:00:00+08:00';
    expect(
      OpsIncidentCreate.parse({ title: ' Leak ', source: 'staff', detectedAt: now, summary: 'x' })
        .title,
    ).toBe('Leak');
    expect(
      OpsIncidentCreate.safeParse({
        title: 'a'.repeat(121),
        source: 'staff',
        detectedAt: now,
        summary: 'x',
      }).success,
    ).toBe(false);
    expect(
      OpsIncidentUpdate.safeParse({
        version: 1,
        occurredFrom: '2026-12-24T10:00:00Z',
        occurredTo: '2026-12-24T09:00:00Z',
      }).success,
    ).toBe(false);
    expect(OpsIncidentUpdate.safeParse({ version: 1, cause: null }).success).toBe(true);
    expect(OpsIncidentStatusBody.safeParse({ version: 1, status: 'closed' }).success).toBe(false);
    expect(
      OpsIncidentStatusBody.safeParse({
        version: 1,
        status: 'closed',
        outcome: 'breach',
        note: 'n',
      }).success,
    ).toBe(true);
    expect(OpsIncidentStatusBody.safeParse({ version: 1, status: 'suspected' }).success).toBe(
      false,
    );
    expect(OpsIncidentTenantBody.safeParse({ state: 'affected', individuals: -1 }).success).toBe(
      false,
    );
    expect(OpsIncidentTenantBody.safeParse({ state: 'possible' }).success).toBe(false);
  });

  it('OpsAlert takes the two incident alert details', () => {
    const base = {
      id: '00000000-0000-4000-8000-000000000001',
      tenant: { id: '00000000-0000-4000-8000-000000000002', name: 'Kaki Bakery' },
      raisedAt: '2026-12-24T02:00:00.000Z',
      acknowledged: null,
    };
    const incidentId = '00000000-0000-4000-8000-000000000003';
    expect(
      OpsAlert.safeParse({
        ...base,
        kind: 'incident_notice_due',
        detail: {
          kind: 'incident_notice_due',
          incidentId,
          ref: 'INC-2026-001',
          confirmedAt: '2026-12-23T14:00:00.000Z',
          dueAt: '2026-12-24T14:00:00.000Z',
        },
      }).success,
    ).toBe(true);
    expect(
      OpsAlert.safeParse({
        ...base,
        kind: 'incident_notice_failed',
        detail: { kind: 'incident_notice_failed', incidentId, ref: 'INC-2026-001', attempts: 30 },
      }).success,
    ).toBe(true);
  });
});
