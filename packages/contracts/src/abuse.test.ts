import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  Message,
  OPS_ALERT_KINDS,
  OPS_AUDIT_ACTIONS,
  OpsAlert,
  OpsAlertQuery,
  RateLimited,
} from './index.js';

const migration = readFileSync(
  fileURLToPath(new URL('../../db/drizzle/0069_abuse_protection.sql', import.meta.url)),
  'utf8',
);
const list = (constraint: string) => {
  const m = migration.match(new RegExp(`"${constraint}" CHECK \\(([^\\n]*)`));
  return [...(m?.[1] ?? '').matchAll(/'([a-z_.]+)'/g)].map((x) => x[1]);
};

describe('abuse protection contracts (FEAT-071 §3)', () => {
  it('mirrors the 0069 checks: alert kinds, operator audit actions, notice kinds', () => {
    // FEAT-072's 0070 widens both with the incident kinds and actions (incidents.test.ts).
    expect(list('operator_alerts_kind_ck')).toEqual(
      OPS_ALERT_KINDS.filter((k) => !k.startsWith('incident_')),
    );
    expect(list('operator_audit_action_ck')).toEqual(
      OPS_AUDIT_ACTIONS.filter((a) => !a.startsWith('incident.') && !a.startsWith('legal.')),
    );
    expect(list('messages_notice_ck')).toContain('rate_limited');
    expect(Message.shape.noticeKind.unwrap().options).toContain('rate_limited');
  });

  it('RateLimited bounds retryAfterSeconds', () => {
    const body = { error: 'rate_limited', message: 'Slow down', retryAfterSeconds: 42 };
    expect(RateLimited.parse(body)).toEqual(body);
    expect(RateLimited.safeParse({ ...body, retryAfterSeconds: 0 }).success).toBe(false);
    expect(RateLimited.safeParse({ ...body, retryAfterSeconds: 3601 }).success).toBe(false);
  });

  it('OpsAlert details are numbers only, by kind', () => {
    const base = {
      id: '00000000-0000-4000-8000-000000000001',
      tenant: { id: '00000000-0000-4000-8000-000000000002', name: 'Kaki Bakery' },
      raisedAt: '2026-12-23T10:00:00+08:00',
      acknowledged: null,
    };
    expect(
      OpsAlert.safeParse({
        ...base,
        kind: 'spend_spike',
        detail: {
          kind: 'spend_spike',
          day: '2026-12-23',
          todayUsd: 3.01,
          averageUsd: 1,
          ratio: 3.01,
          baselineDays: 30,
        },
      }).success,
    ).toBe(true);
    expect(
      OpsAlert.safeParse({
        ...base,
        kind: 'message_limit',
        detail: { kind: 'message_limit', hour: '2026-12-23T10', refused: 10, visitors: 2 },
      }).success,
    ).toBe(true);
    expect(
      OpsAlert.safeParse({
        ...base,
        kind: 'message_limit',
        detail: { kind: 'message_limit', hour: '2026-12-23', refused: 10, visitors: 2 },
      }).success,
    ).toBe(false);
  });

  it('OpsAlertQuery defaults to open and is strict', () => {
    expect(OpsAlertQuery.parse({}).state).toBe('open');
    expect(OpsAlertQuery.safeParse({ state: 'closed' }).success).toBe(false);
    expect(OpsAlertQuery.safeParse({ q: 'x' }).success).toBe(false);
  });
});
