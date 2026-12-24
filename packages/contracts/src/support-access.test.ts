import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CreateSupportGrantBody,
  Me,
  OPS_AUDIT_ACTIONS,
  OpsTenantDetail,
  SUPPORT_AREAS,
  SUPPORT_END_REASONS,
  SUPPORT_HOURS,
  SUPPORT_NOTE_MAX,
  SupportAccessView,
  SupportConversationQuery,
  SupportEnded,
  SupportFactQuery,
  SupportSession,
} from './index.js';

const id = '7f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const at = '2026-12-01T02:00:00.000Z';
const migration = readFileSync(
  fileURLToPath(new URL('../../db/drizzle/0064_support_access.sql', import.meta.url)),
  'utf8',
);

describe('support access contracts (FEAT-063 §3)', () => {
  it('accepts each grant length and area set, and trims the note', () => {
    for (const hours of SUPPORT_HOURS)
      expect(CreateSupportGrantBody.parse({ hours, areas: ['knowledge'] }).hours).toBe(hours);
    expect(
      CreateSupportGrantBody.parse({
        hours: 4,
        areas: ['conversations', 'knowledge'],
        note: '  hi ',
      }).note,
    ).toBe('hi');
  });

  it.each([
    ['another length', { hours: 2, areas: ['knowledge'] }],
    ['no area', { hours: 1, areas: [] }],
    ['an unknown area', { hours: 1, areas: ['contacts'] }],
    ['a repeated area', { hours: 1, areas: ['knowledge', 'knowledge'] }],
    ['a long note', { hours: 1, areas: ['knowledge'], note: 'x'.repeat(SUPPORT_NOTE_MAX + 1) }],
    ['an extra field', { hours: 1, areas: ['knowledge'], operatorId: id }],
  ])('refuses %s', (_label, body) => {
    expect(CreateSupportGrantBody.safeParse(body).success).toBe(false);
  });

  it('round-trips the dashboard view and the operator session', () => {
    const grant = {
      id,
      areas: ['conversations'],
      hours: 1,
      note: null,
      grantedAt: at,
      expiresAt: at,
      grantedBy: { id, name: 'Mei' },
      state: 'active',
      revokedAt: null,
      revokedBy: null,
      sessions: [
        { operatorName: 'Sam', startedAt: at, lastSeenAt: at, endedAt: at, endReason: 'idle' },
      ],
    };
    const view = { current: grant, history: [{ ...grant, state: 'revoked', revokedAt: at }] };
    expect(SupportAccessView.parse(view)).toEqual(view);
    const session = {
      id,
      tenant: { id, name: 'Kaki Bakery' },
      areas: ['knowledge'],
      expiresAt: at,
      grantedByName: null,
      startedAt: at,
    };
    expect(SupportSession.parse(session)).toEqual(session);
    expect(
      SupportEnded.parse({ error: 'support_ended', message: 'x', reason: 'no_session' }).reason,
    ).toBe('no_session');
  });

  it('defaults Me.supportAccess and accepts OpsTenantDetail without support (FEAT-070 payloads)', () => {
    const me = Me.parse({
      user: { id, email: 'a@b.c', displayName: null },
      role: 'agent',
      tenant: null,
      canApprove: false,
      canReassign: false,
    });
    expect(me.supportAccess).toBeNull();
    expect(OpsTenantDetail.shape.support.parse(undefined)).toBeUndefined();
    expect(
      OpsTenantDetail.shape.support.parse({
        grant: {
          id,
          areas: ['knowledge'],
          grantedAt: at,
          expiresAt: at,
          grantedByName: null,
          operator: { id, name: 'Sam' },
        },
        mySession: { id, startedAt: at },
      })?.mySession?.id,
    ).toBe(id);
  });

  it('support reads take no assignee filter and only the fact filters of §3', () => {
    expect(SupportConversationQuery.parse({}).view).toBe('open');
    expect(SupportConversationQuery.safeParse({ assignee: 'me' }).success).toBe(false);
    expect(SupportFactQuery.safeParse({ q: 'cake', status: 'approved' }).success).toBe(true);
    expect(SupportFactQuery.safeParse({ sourceId: id }).success).toBe(false);
  });

  it('mirrors the 0064 checks: audit actions, areas, end reasons', () => {
    const list = (constraint: string) => {
      const m = migration.match(new RegExp(`"${constraint}" CHECK \\(([^\\n]*)`));
      return [...(m?.[1] ?? '').matchAll(/'([a-z_.]+)'/g)].map((x) => x[1]);
    };
    // FEAT-071's 0069 widens the check with `alert.acknowledged` (abuse.test.ts mirrors that),
    // FEAT-072's 0070 with the `incident.*` actions (incidents.test.ts), FEAT-073's 0071 with
    // the `legal.*` actions (legal.test.ts).
    expect(list('operator_audit_action_ck')).toEqual(
      OPS_AUDIT_ACTIONS.filter(
        (a) => a !== 'alert.acknowledged' && !a.startsWith('incident.') && !a.startsWith('legal.'),
      ),
    );
    expect(list('support_grants_areas_ck')).toEqual([...SUPPORT_AREAS]);
    expect(list('support_sessions_end_ck')).toEqual([...SUPPORT_END_REASONS]);
    expect(migration).toContain(`"hours" in (${SUPPORT_HOURS.join(', ')})`);
  });
});
