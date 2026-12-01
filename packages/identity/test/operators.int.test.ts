/**
 * Platform Operator identity on the real schema, as the operator zone (FEAT-070 T3;
 * AC-1, AC-2, AC-3, AC-8).
 */
import { startTestDatabase, type TestDatabase } from '@kaki/db/testing';
import type { Email, Mailer } from '@kaki/platform';
import { localSealer } from '@kaki/platform/secrets';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { base32Decode, totpAt, totpStep } from '../src/index.js';
import {
  addOperator,
  authenticateOperator,
  confirmOperatorEnrolment,
  consumeOperatorLink,
  disableOperator,
  OperatorError,
  operatorStepUp,
  passOperatorChallenge,
  regenerateOperatorRecoveryCodes,
  requestOperatorLink,
  resetOperatorTwoStep,
  signOutOperator,
  signOutOperatorEverywhere,
  startOperatorEnrolment,
  type OperatorAuth,
  type OperatorTwoStepDeps,
} from '../src/operators/index.js';

const cfg = { secret: 'o'.repeat(32), consoleUrl: 'http://localhost:5174' };
const sealer = localSealer(randomBytes(32));

let tdb: TestDatabase;
let owner: pg.Client;
let clock = Date.now();
const now = () => new Date(clock);
const op = () => tdb.zone('operator');
const deps = (): OperatorTwoStepDeps => ({
  opDb: op(),
  sealer,
  issuer: 'KakiAgent Operator',
  now,
});
const tick = (ms = 30_000) => (clock += ms);
const codeFor = (secret: string) => totpAt(base32Decode(secret), totpStep(now()));
const wrongFor = (secret: string) => String((Number(codeFor(secret)) + 1) % 1e6).padStart(6, '0');

function fakeMailer() {
  const sent: Email[] = [];
  const mailer: Mailer & { sent: Email[] } = {
    sent,
    async send(e) {
      sent.push(e);
    },
    async close() {},
  };
  return mailer;
}
const tokenIn = (e: Email) => /#token=([A-Za-z0-9_-]{43})/.exec(e.text)![1]!;

const auditRows = async (operatorId: string) =>
  (
    await owner.query<{
      actor: string;
      action: string;
      detail: Record<string, unknown>;
      target_tenant_id: string | null;
    }>(
      `select actor, action, detail, target_tenant_id from operator_audit where operator_id = $1 order by seq`,
      [operatorId],
    )
  ).rows;

async function link(email: string) {
  const mailer = fakeMailer();
  await requestOperatorLink(op(), mailer, cfg, email, { now: now() });
  return mailer.sent;
}

async function session(email: string): Promise<{ token: string; auth: OperatorAuth }> {
  const [mail] = await link(email);
  const { sessionToken } = await consumeOperatorLink(
    op(),
    tokenIn(mail!),
    { ip: '203.0.113.9', userAgent: 'vitest' },
    now(),
  );
  return { token: sessionToken, auth: (await authenticateOperator(op(), sessionToken, now()))! };
}

/** A new operator, enrolled; returns their base32 secret and recovery codes. */
async function enrolled(email: string) {
  await addOperator(op(), email, 'Test Op');
  const s = await session(email);
  expect(s.auth.state).toBe('enrol');
  const { secret } = await startOperatorEnrolment(deps(), s.auth);
  const codes = await confirmOperatorEnrolment(deps(), s.auth, codeFor(secret));
  tick();
  return { ...s, secret, codes, auth: (await authenticateOperator(op(), s.token, now()))! };
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  owner = new pg.Client({ connectionString: tdb.ownerUrl });
  await owner.connect();
});
afterAll(async () => {
  await owner?.end();
  await tdb?.stop();
});
beforeEach(() => {
  clock = Date.now();
});

describe('operator links (AC-2)', () => {
  it('mails a link only to an active operator', async () => {
    const sent = await link('Operator@KakiAgent.test ');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('operator@kakiagent.test');
    expect(sent[0]!.text).toContain('http://localhost:5174/verify#token=');
    expect(await link('nobody@kakiagent.test')).toEqual([]);
    await addOperator(op(), 'gone@kakiagent.test', 'Gone');
    await disableOperator(op(), 'gone@kakiagent.test');
    expect(await link('gone@kakiagent.test')).toEqual([]);
  });

  it('a mail failure is reported to the callback, never thrown', async () => {
    const errors: unknown[] = [];
    const broken: Mailer = {
      async send() {
        throw new Error('smtp down');
      },
      async close() {},
    };
    await requestOperatorLink(op(), broken, cfg, 'operator@kakiagent.test', {
      onMailError: (e) => errors.push(e),
    });
    expect(errors).toHaveLength(1);
  });

  it('a link works once, for 15 minutes', async () => {
    const [mail] = await link('operator@kakiagent.test');
    const token = tokenIn(mail!);
    const first = await consumeOperatorLink(op(), token, {}, now());
    expect(first.state).toBe('enrol');
    await expect(consumeOperatorLink(op(), token, {}, now())).rejects.toMatchObject({
      code: 'link_invalid',
    });
    const [late] = await link('operator@kakiagent.test');
    tick(15 * 60_000);
    await expect(consumeOperatorLink(op(), tokenIn(late!), {}, now())).rejects.toMatchObject({
      code: 'link_invalid',
    });
    await expect(consumeOperatorLink(op(), 'not-a-token', {}, now())).rejects.toBeInstanceOf(
      OperatorError,
    );
  });

  it('a disabled operator cannot use a link mailed before', async () => {
    await addOperator(op(), 'late-disable@kakiagent.test', 'Late');
    const [mail] = await link('late-disable@kakiagent.test');
    await disableOperator(op(), 'late-disable@kakiagent.test');
    await expect(consumeOperatorLink(op(), tokenIn(mail!), {}, now())).rejects.toMatchObject({
      code: 'link_invalid',
    });
  });

  it('purges expired links and sessions ended over 30 days ago at sign-in', async () => {
    const { id } = await addOperator(op(), 'purge@kakiagent.test', 'Purge');
    await owner.query(
      `insert into operator_links (operator_id, token_hash, expires_at) values ($1, '\\x01', now() - interval '1 hour')`,
      [id],
    );
    await owner.query(
      `insert into operator_sessions (operator_id, token_hash, expires_at, revoked_at)
       values ($1, '\\x02', now() - interval '40 days', now() - interval '40 days'),
              ($1, '\\x03', now() - interval '2 days', now() - interval '2 days')`,
      [id],
    );
    await session('purge@kakiagent.test');
    const links = await owner.query(
      `select 1 from operator_links where operator_id = $1 and expires_at <= now()`,
      [id],
    );
    expect(links.rowCount).toBe(0);
    const sessions = await owner.query(
      `select token_hash from operator_sessions where operator_id = $1`,
      [id],
    );
    expect(sessions.rows.map((r) => r.token_hash.toString('hex'))).toContain('03');
    expect(sessions.rows.map((r) => r.token_hash.toString('hex'))).not.toContain('02');
  });
});

describe('enrolment, challenge and lockout (AC-1, AC-8)', () => {
  it('enrols with 10 recovery codes; the session becomes ok with a fresh step-up', async () => {
    const e = await enrolled('enrol@kakiagent.test');
    expect(e.codes).toHaveLength(10);
    expect(e.auth.state).toBe('ok');
    expect(e.auth.stepUpFresh).toBe(true);
    const rows = await auditRows(e.auth.operatorId);
    expect(rows.map((r) => r.action)).toEqual(['operator.added', 'operator.enrolled']);
    expect(rows[0]).toMatchObject({ actor: 'cli', detail: {} });
  });

  it('a pending session cannot step up or start enrolment again once enrolled', async () => {
    const e = await enrolled('pending@kakiagent.test');
    const s = await session('pending@kakiagent.test');
    expect(s.auth.state).toBe('challenge');
    expect(s.auth.stepUpFresh).toBe(false);
    await expect(operatorStepUp(deps(), s.auth, { code: codeFor(e.secret) })).rejects.toMatchObject(
      {
        code: 'wrong_state',
      },
    );
    await expect(startOperatorEnrolment(deps(), s.auth)).rejects.toMatchObject({
      code: 'wrong_state',
    });
  });

  it('a TOTP passes the challenge; a replayed step is refused', async () => {
    const e = await enrolled('challenge@kakiagent.test');
    const s = await session('challenge@kakiagent.test');
    const code = codeFor(e.secret);
    const res = await passOperatorChallenge(deps(), s.auth, { code });
    expect(res).toEqual({ recoveryCodesLeft: 10 });
    const after = (await authenticateOperator(op(), s.token, now()))!;
    expect(after.state).toBe('ok');
    const s2 = await session('challenge@kakiagent.test');
    await expect(passOperatorChallenge(deps(), s2.auth, { code })).rejects.toMatchObject({
      code: 'code_invalid',
      extra: { attemptsLeft: 4 },
    });
    const rows = await auditRows(e.auth.operatorId);
    expect(rows.slice(-2)).toEqual([
      expect.objectContaining({ action: 'operator.signed_in', detail: { method: 'totp' } }),
      expect.objectContaining({ action: 'operator.code_failed', detail: {} }),
    ]);
  });

  it('a recovery code works once', async () => {
    const e = await enrolled('recovery@kakiagent.test');
    const s = await session('recovery@kakiagent.test');
    const res = await passOperatorChallenge(deps(), s.auth, {
      recoveryCode: e.codes[0]!.toUpperCase(),
    });
    expect(res.recoveryCodesLeft).toBe(9);
    const s2 = await session('recovery@kakiagent.test');
    await expect(
      passOperatorChallenge(deps(), s2.auth, { recoveryCode: e.codes[0]! }),
    ).rejects.toMatchObject({
      code: 'code_invalid',
    });
    const actions = (await auditRows(e.auth.operatorId)).map((r) => [r.action, r.detail]);
    expect(actions.slice(-3)).toEqual([
      ['operator.recovery_code_used', {}],
      ['operator.signed_in', { method: 'recovery' }],
      ['operator.code_failed', {}],
    ]);
  });

  it('5 wrong codes lock 15 minutes; a right code is refused until then; a recovery code clears it', async () => {
    const e = await enrolled('lock@kakiagent.test');
    const s = await session('lock@kakiagent.test');
    for (let i = 4; i >= 1; i--)
      await expect(
        passOperatorChallenge(deps(), s.auth, { code: wrongFor(e.secret) }),
      ).rejects.toMatchObject({
        code: 'code_invalid',
        extra: { attemptsLeft: i },
      });
    const locked = await passOperatorChallenge(deps(), s.auth, { code: wrongFor(e.secret) }).catch(
      (x) => x,
    );
    expect(locked).toMatchObject({ code: 'locked' });
    expect((locked as OperatorError).extra.until!.getTime()).toBe(clock + 15 * 60_000);
    tick();
    await expect(
      passOperatorChallenge(deps(), s.auth, { code: codeFor(e.secret) }),
    ).rejects.toMatchObject({
      code: 'locked',
    });
    const rows = await auditRows(e.auth.operatorId);
    expect(rows.filter((r) => r.action === 'operator.code_failed')).toHaveLength(4);
    expect(rows.filter((r) => r.action === 'operator.locked')).toHaveLength(1);
    tick(15 * 60_000);
    // After the lock the counter starts again; a right code passes.
    const fresh = await session('lock@kakiagent.test');
    expect(await passOperatorChallenge(deps(), fresh.auth, { code: codeFor(e.secret) })).toEqual({
      recoveryCodesLeft: 10,
    });
  });

  it('a recovery code works while locked', async () => {
    const e = await enrolled('lock2@kakiagent.test');
    const s = await session('lock2@kakiagent.test');
    for (let i = 0; i < 5; i++)
      await passOperatorChallenge(deps(), s.auth, { code: wrongFor(e.secret) }).catch(() => {});
    expect(await passOperatorChallenge(deps(), s.auth, { recoveryCode: e.codes[1]! })).toEqual({
      recoveryCodesLeft: 9,
    });
    const { rows } = await owner.query(
      `select failed_attempts, locked_until from operators where id = $1`,
      [e.auth.operatorId],
    );
    expect(rows[0]).toEqual({ failed_attempts: 0, locked_until: null });
  });

  it('step-up refreshes for 10 minutes; recovery codes need it', async () => {
    const e = await enrolled('stepup@kakiagent.test');
    tick(11 * 60_000);
    const stale = (await authenticateOperator(op(), e.token, now()))!;
    expect(stale.stepUpFresh).toBe(false);
    await expect(regenerateOperatorRecoveryCodes(deps(), stale)).rejects.toMatchObject({
      code: 'step_up_required',
    });
    const { stepUpUntil } = await operatorStepUp(deps(), stale, { code: codeFor(e.secret) });
    expect(stepUpUntil.getTime()).toBe(clock + 10 * 60_000);
    const fresh = (await authenticateOperator(op(), e.token, now()))!;
    expect(fresh.stepUpFresh).toBe(true);
    const codes = await regenerateOperatorRecoveryCodes(deps(), fresh);
    expect(codes).toHaveLength(10);
    expect(codes).not.toContain(e.codes[0]);
    const actions = (await auditRows(e.auth.operatorId)).map((r) => r.action);
    expect(actions.slice(-2)).toEqual(['operator.step_up', 'operator.recovery_codes_regenerated']);
  });
});

describe('sessions (AC-3)', () => {
  it('end after 30 minutes idle and 8 hours absolute', async () => {
    const e = await enrolled('idle@kakiagent.test');
    tick(29 * 60_000);
    expect(await authenticateOperator(op(), e.token, now())).not.toBeNull();
    tick(29 * 60_000);
    expect(await authenticateOperator(op(), e.token, now())).not.toBeNull();
    tick(31 * 60_000);
    expect(await authenticateOperator(op(), e.token, now())).toBeNull();

    const s = await session('idle@kakiagent.test');
    for (let i = 0; i < 16; i++) {
      tick(29 * 60_000);
      expect(await authenticateOperator(op(), s.token, now()), `after ${i}`).not.toBeNull();
    }
    tick(29 * 60_000); // 8 h 13 min after the start
    expect(await authenticateOperator(op(), s.token, now())).toBeNull();
  });

  it('sign-out and sign-out everywhere end sessions at once', async () => {
    const e = await enrolled('signout@kakiagent.test');
    const other = await session('signout@kakiagent.test');
    await signOutOperator(op(), e.auth, '203.0.113.9');
    expect(await authenticateOperator(op(), e.token, now())).toBeNull();
    expect(await authenticateOperator(op(), other.token, now())).not.toBeNull();
    const third = await session('signout@kakiagent.test');
    await signOutOperatorEverywhere(op(), third.auth);
    expect(await authenticateOperator(op(), other.token, now())).toBeNull();
    expect(await authenticateOperator(op(), third.token, now())).toBeNull();
    const actions = (await auditRows(e.auth.operatorId)).map((r) => r.action);
    expect(actions.slice(-2)).toEqual(['operator.signed_out', 'operator.signed_out_everywhere']);
    const ip = await owner.query(
      `select host(ip) ip from operator_audit where operator_id = $1 and action = 'operator.signed_out'`,
      [e.auth.operatorId],
    );
    expect(ip.rows[0].ip).toBe('203.0.113.9');
  });

  it('disable and two-step reset revoke sessions; reset makes the next sign-in enrol', async () => {
    const e = await enrolled('reset@kakiagent.test');
    await resetOperatorTwoStep(op(), 'reset@kakiagent.test');
    expect(await authenticateOperator(op(), e.token, now())).toBeNull();
    const s = await session('reset@kakiagent.test');
    expect(s.auth.state).toBe('enrol');
    const { rows } = await owner.query(
      `select count(*)::int n from operator_recovery_codes where operator_id = $1`,
      [e.auth.operatorId],
    );
    expect(rows[0].n).toBe(0);
    await disableOperator(op(), 'reset@kakiagent.test');
    expect(await authenticateOperator(op(), s.token, now())).toBeNull();
    const actions = (await auditRows(e.auth.operatorId)).map((r) => [r.actor, r.action]);
    expect(actions).toContainEqual(['cli', 'operator.two_step_reset']);
    expect(actions.at(-1)).toEqual(['cli', 'operator.disabled']);
  });

  it('the CLI refuses a duplicate or unknown operator', async () => {
    await addOperator(op(), 'dup@kakiagent.test', 'Dup');
    await expect(addOperator(op(), 'DUP@kakiagent.test', 'Dup')).rejects.toMatchObject({
      code: 'exists',
    });
    await expect(disableOperator(op(), 'none@kakiagent.test')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(addOperator(op(), 'bad', 'X')).rejects.toMatchObject({ code: 'invalid' });
  });
});
