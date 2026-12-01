import { describe, expect, it } from 'vitest';
import { closeForInboxEvent, wsRefusal } from './ws-gate.js';

const T = '00000000-0000-4000-8000-000000000001';

describe('dashboard sockets and tenant suspension (FEAT-070 §5.5, AC-7)', () => {
  it('refuses a suspended tenant with 4403 tenant_suspended', () => {
    expect(wsRefusal({ mfa: 'ok', tenantId: T, tenantStatus: 'suspended' })).toEqual({
      code: 4403,
      reason: 'tenant_suspended',
    });
    expect(wsRefusal({ mfa: 'ok', tenantId: T, tenantStatus: 'active' })).toBeNull();
  });

  it('keeps the earlier refusals first', () => {
    expect(wsRefusal({ mfa: 'challenge', tenantId: T, tenantStatus: 'suspended' })?.code).toBe(
      4401,
    );
    expect(wsRefusal({ mfa: 'ok', tenantId: null, tenantStatus: null })?.reason).toBe(
      'no_workspace',
    );
  });

  it('closes open sockets with 4403 on the tenant_suspended event only', () => {
    expect(closeForInboxEvent({ type: 'tenant_suspended' })).toEqual({
      code: 4403,
      reason: 'tenant_suspended',
    });
    expect(closeForInboxEvent({ type: 'session_ended' })).toBeNull();
    expect(closeForInboxEvent({ type: 'conversation' })).toBeNull();
  });
});

describe('dashboard sockets and tenant deletion (FEAT-010 §3, AC-6)', () => {
  it('refuses a tenant scheduled for deletion with 4403 tenant_deleting', () => {
    expect(wsRefusal({ mfa: 'ok', tenantId: T, tenantStatus: 'deleting' })).toEqual({
      code: 4403,
      reason: 'tenant_deleting',
    });
  });

  it('closes open sockets with 4403 on the tenant_deleting event', () => {
    expect(closeForInboxEvent({ type: 'tenant_deleting' })).toEqual({
      code: 4403,
      reason: 'tenant_deleting',
    });
  });
});
