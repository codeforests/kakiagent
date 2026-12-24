import { describe, expect, it } from 'vitest';
import { assertOperatorAudit, OperatorAuditError } from './audit.js';

const op = '7f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const tenant = '0b1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b';

describe('operator audit detail shapes (FEAT-070 §5.3)', () => {
  it('accepts each action with its shape', () => {
    for (const e of [
      {
        actor: 'operator',
        operatorId: op,
        action: 'operator.signed_in',
        detail: { method: 'totp' },
      },
      { actor: 'operator', operatorId: op, action: 'operator.code_failed' },
      { actor: 'cli', operatorId: op, action: 'operator.added' },
      { actor: 'operator', operatorId: op, action: 'tenant.viewed', tenantId: tenant },
      {
        actor: 'operator',
        operatorId: op,
        action: 'tenant.plan_changed',
        tenantId: tenant,
        detail: { from: 'growth', to: 'pro' },
      },
      {
        actor: 'operator',
        operatorId: op,
        action: 'tenant.suspended',
        tenantId: tenant,
        detail: { reason: 'security', note: 'Phishing pages' },
      },
      {
        actor: 'operator',
        operatorId: op,
        action: 'tenant.suspended',
        tenantId: tenant,
        detail: { reason: 'other', note: undefined },
      },
      {
        actor: 'operator',
        operatorId: op,
        action: 'tenant.unsuspended',
        tenantId: tenant,
        detail: {},
      },
    ] as const)
      expect(() => assertOperatorAudit(e), e.action).not.toThrow();
  });

  it('rejects free text, wrong values, missing keys and mismatched actors or tenants', () => {
    for (const e of [
      {
        actor: 'operator',
        operatorId: op,
        action: 'operator.code_failed',
        detail: { code: '123456' },
      },
      { actor: 'operator', operatorId: op, action: 'operator.signed_in', detail: {} },
      {
        actor: 'operator',
        operatorId: op,
        action: 'operator.signed_in',
        detail: { method: 'sms' },
      },
      {
        actor: 'operator',
        operatorId: op,
        action: 'tenant.plan_changed',
        tenantId: tenant,
        detail: { from: 'growth', to: 'gold' },
      },
      {
        actor: 'operator',
        operatorId: op,
        action: 'tenant.suspended',
        tenantId: tenant,
        detail: { reason: 'security', note: 'x'.repeat(501) },
      },
      {
        actor: 'operator',
        operatorId: op,
        action: 'tenant.suspended',
        tenantId: tenant,
        detail: { reason: 'security', email: 'a@b.c' },
      },
      { actor: 'operator', operatorId: op, action: 'tenant.viewed' },
      {
        actor: 'operator',
        operatorId: op,
        action: 'operator.step_up',
        tenantId: tenant,
        detail: { method: 'totp' },
      },
      { actor: 'cli', operatorId: op, action: 'operator.signed_out' },
      { actor: 'operator', operatorId: op, action: 'operator.added' },
      { actor: 'operator', operatorId: null, action: 'operator.signed_out' },
      { actor: 'operator', operatorId: op, action: 'tenant.deleted', tenantId: tenant },
    ] as const)
      expect(() => assertOperatorAudit(e as never), JSON.stringify(e)).toThrow(OperatorAuditError);
  });
});

describe('incident operator audit shapes (FEAT-072 §3)', () => {
  const incidentId = '1a1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
  const base = { incidentId, ref: 'INC-2026-001' };
  it('accepts ids and codes', () => {
    for (const e of [
      { actor: 'operator', operatorId: op, action: 'incident.recorded', detail: base },
      {
        actor: 'operator',
        operatorId: op,
        action: 'incident.status_changed',
        detail: { ...base, status: 'closed', outcome: 'breach' },
      },
      {
        actor: 'operator',
        operatorId: op,
        action: 'incident.tenant_assessed',
        tenantId: tenant,
        detail: { ...base, state: 'affected' },
      },
      {
        actor: 'operator',
        operatorId: op,
        action: 'incident.notice_queued',
        tenantId: tenant,
        detail: { ...base, kind: 'initial', noticeId: incidentId },
      },
    ] as const)
      expect(() => assertOperatorAudit(e), e.action).not.toThrow();
  });
  it('rejects text, a missing tenant and a bad ref', () => {
    for (const e of [
      {
        actor: 'operator',
        operatorId: op,
        action: 'incident.recorded',
        detail: { ...base, title: 'Leak' },
      },
      { actor: 'operator', operatorId: op, action: 'incident.tenant_added', detail: base },
      {
        actor: 'operator',
        operatorId: op,
        action: 'incident.noted',
        detail: { incidentId, ref: 'S8812345A' },
      },
    ])
      expect(() => assertOperatorAudit(e as never), JSON.stringify(e)).toThrow(OperatorAuditError);
  });
});
