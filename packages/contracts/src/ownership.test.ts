import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  IncomingTransfer,
  Me,
  MemberEvent,
  namesMatch,
  OPS_ERRORS,
  OpsTenantDetail,
  OpsTenantQuery,
  OwnershipView,
  RequestTransferBody,
  RestoreDeletionResponse,
  ScheduleDeletionBody,
  TRANSFER_STATES,
} from './index.js';

const id = '7f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const at = '2026-12-01T02:00:00.000Z';
const migration = readFileSync(
  fileURLToPath(new URL('../../db/drizzle/0065_ownership_deletion.sql', import.meta.url)),
  'utf8',
);

describe('ownership and deletion contracts (FEAT-010 §3)', () => {
  it('stored transfer states match the 0065 check; expired is computed', () => {
    for (const s of TRANSFER_STATES.filter((x) => x !== 'expired'))
      expect(migration).toContain(`'${s}'`);
    expect(migration).toMatch(
      /ownership_transfers_status_ck.*\('pending', 'accepted', 'declined', 'cancelled'\)/,
    );
  });

  it('round-trips the Owner view', () => {
    const view = {
      admins: [{ userId: id, name: null, email: 'a@example.test' }],
      transfer: {
        id,
        to: { userId: id, name: 'Ah Kow', email: 'a@example.test' },
        from: { userId: id, name: null },
        state: 'expired',
        createdAt: at,
        expiresAt: at,
        answeredAt: null,
      },
      deletion: {
        requestedAt: at,
        deleteAfter: at,
        requestedBy: { userId: id, name: 'Mei' },
        restorable: true,
      },
    };
    expect(OwnershipView.parse(view)).toEqual(view);
    expect(
      IncomingTransfer.parse({
        id,
        from: { name: null, email: 'o@x.test' },
        business: 'B',
        expiresAt: at,
        state: 'pending',
      }).state,
    ).toBe('pending');
  });

  it('bodies are strict and the confirmation name is trimmed', () => {
    expect(RequestTransferBody.safeParse({ userId: id, tenantId: id }).success).toBe(false);
    expect(RequestTransferBody.safeParse({ userId: 'nope' }).success).toBe(false);
    expect(ScheduleDeletionBody.parse({ confirmName: '  Kaki Bakery ' }).confirmName).toBe(
      'Kaki Bakery',
    );
    expect(ScheduleDeletionBody.safeParse({ confirmName: '   ' }).success).toBe(false);
    expect(ScheduleDeletionBody.safeParse({ confirmName: 'x'.repeat(121) }).success).toBe(false);
    expect(
      RestoreDeletionResponse.parse({ restored: true, channelsToReconnect: ['telegram', 'email'] })
        .channelsToReconnect,
    ).toHaveLength(2);
  });

  it('namesMatch ignores case and spacing, nothing else', () => {
    expect(namesMatch(' kaki   BAKERY ', 'Kaki Bakery')).toBe(true);
    expect(namesMatch('Kaki Bakery Pte', 'Kaki Bakery')).toBe(false);
    expect(namesMatch('KakiBakery', 'Kaki Bakery')).toBe(false);
    expect(namesMatch('', '')).toBe(false);
  });

  it('Me carries deleting, the schedule and an incoming transfer (defaults null)', () => {
    const base = {
      user: { id, email: 'o@x.test', displayName: null },
      role: 'owner',
      tenant: { id, name: 'B', status: 'deleting', deletion: { requestedAt: at, deleteAfter: at } },
      canApprove: true,
      canReassign: true,
    };
    const me = Me.parse(base);
    expect(me.tenant?.status).toBe('deleting');
    expect(me.incomingTransfer).toBeNull();
    expect(
      Me.parse({ ...base, tenant: { id, name: 'B', status: 'active' } }).tenant?.deletion,
    ).toBeNull();
    expect(
      Me.parse({ ...base, incomingTransfer: { id, fromName: null, expiresAt: at } })
        .incomingTransfer?.id,
    ).toBe(id);
  });

  it('operator state deleting, the detail schedule, the filter and the 409 code', () => {
    expect(OpsTenantQuery.parse({ state: 'deleting' }).state).toBe('deleting');
    expect(OPS_ERRORS).toContain('tenant_deleting');
    const shape = OpsTenantDetail.shape;
    expect(shape.status.parse('deleting')).toBe('deleting');
    expect(shape.deletion.parse(null)).toBeNull();
    expect(shape.deletion.parse({ requestedAt: at, deleteAfter: at })).toEqual({
      requestedAt: at,
      deleteAfter: at,
    });
  });

  it('MemberEvent role_changed', () => {
    expect(MemberEvent.parse({ type: 'role_changed' })).toEqual({ type: 'role_changed' });
  });
});
