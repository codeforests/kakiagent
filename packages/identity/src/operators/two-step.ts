import { schema, sql, type Tx, type ZoneDb } from '@kaki/db';
import type { SecretSealer } from '@kaki/platform/secrets';
import { hashRecoveryCode, newRecoveryCodes } from '../recovery.js';
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from '../totp.js';
import { operatorAudit } from './audit.js';
import { OperatorError } from './errors.js';
import { STEP_UP_MINUTES, type OperatorAuth } from './sessions.js';

/**
 * Operator two-step (AUTH-03; FEAT-070 §5.1, D3, D4): mandatory TOTP with recovery codes at
 * enrolment, the sign-in challenge, step-up within 10 minutes for tenant changes and code
 * regeneration. 5 wrong codes lock 15 minutes; a replayed step is refused.
 */
export interface OperatorTwoStepDeps {
  opDb: ZoneDb;
  sealer: SecretSealer;
  /** The issuer authenticator apps show ("KakiAgent Operator"). */
  issuer: string;
  now?: () => Date;
}

export const OPERATOR_MAX_ATTEMPTS = 5;
export const OPERATOR_LOCK_MINUTES = 15;
const MIN = 60_000;

export type SecondFactor = { code: string } | { recoveryCode: string };

const aad = (operatorId: string) => `operator-totp:${operatorId}`;
const nowOf = (deps: OperatorTwoStepDeps) => (deps.now ?? (() => new Date()))();

function need(op: OperatorAuth, state: OperatorAuth['state']) {
  if (op.state !== state) throw new OperatorError('wrong_state');
}

async function storeRecoveryCodes(tx: Tx, operatorId: string, now: Date): Promise<string[]> {
  const codes = newRecoveryCodes();
  await tx.execute(sql`delete from operator_recovery_codes where operator_id = ${operatorId}`);
  await tx
    .insert(schema.operatorRecoveryCodes)
    .values(codes.map((c) => ({ operatorId, codeHash: hashRecoveryCode(c), createdAt: now })));
  return codes;
}

export async function startOperatorEnrolment(
  deps: OperatorTwoStepDeps,
  op: OperatorAuth,
): Promise<{ secret: string; otpauthUri: string }> {
  need(op, 'enrol');
  const secret = newTotpSecret();
  const sealed = await deps.sealer.seal(secret, aad(op.operatorId));
  const res = await deps.opDb.db.execute(
    sql`update operators set totp_secret_ciphertext = ${Buffer.from(sealed.ciphertext)},
          totp_key_ref = ${sealed.keyRef}, last_used_step = null
        where id = ${op.operatorId} and totp_confirmed_at is null`,
  );
  if (!res.rowCount) throw new OperatorError('wrong_state');
  return { secret: base32Encode(secret), otpauthUri: otpauthUri(secret, op.email, deps.issuer) };
}

interface OperatorRow extends Record<string, unknown> {
  totp_secret_ciphertext: Buffer | null;
  totp_key_ref: string | null;
  totp_confirmed_at: Date | null;
  last_used_step: string | number | null;
  failed_attempts: number;
  locked_until: Date | null;
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: OperatorError };

/**
 * One code (or recovery code) for `op`, in one transaction that locks the operator row. The
 * failure counter, the lock and their audit rows commit even when the code is wrong, so the
 * error is thrown after the transaction. `onPass` runs inside it on success.
 */
async function checkFactor<T>(
  deps: OperatorTwoStepDeps,
  op: OperatorAuth,
  input: SecondFactor,
  enrolling: boolean,
  ip: string | null | undefined,
  onPass: (tx: Tx, method: 'totp' | 'recovery', now: Date) => Promise<T>,
): Promise<T> {
  const now = nowOf(deps);
  const audit = (tx: Tx, action: 'operator.code_failed' | 'operator.locked') =>
    operatorAudit(tx, { actor: 'operator', operatorId: op.operatorId, action, ip });
  const outcome = await deps.opDb.db.transaction(async (tx): Promise<Outcome<T>> => {
    const { rows } = await tx.execute<OperatorRow>(
      sql`select totp_secret_ciphertext, totp_key_ref, totp_confirmed_at, last_used_step,
                 failed_attempts, locked_until
            from operators where id = ${op.operatorId} for update`,
    );
    const o = rows[0];
    if (!o || !o.totp_secret_ciphertext || !o.totp_key_ref) throw new OperatorError('wrong_state');
    if (enrolling !== (o.totp_confirmed_at === null)) throw new OperatorError('wrong_state');
    const locked = o.locked_until !== null && new Date(o.locked_until) > now;

    const fail = async (): Promise<Outcome<T>> => {
      if (locked) {
        await audit(tx, 'operator.code_failed');
        return { ok: false, error: new OperatorError('code_invalid', { attemptsLeft: 0 }) };
      }
      const failed = o.failed_attempts + 1;
      if (failed >= OPERATOR_MAX_ATTEMPTS) {
        const until = new Date(now.getTime() + OPERATOR_LOCK_MINUTES * MIN);
        await tx.execute(
          sql`update operators set failed_attempts = 0, locked_until = ${until} where id = ${op.operatorId}`,
        );
        await audit(tx, 'operator.locked');
        return { ok: false, error: new OperatorError('locked', { until }) };
      }
      await tx.execute(
        sql`update operators set failed_attempts = ${failed} where id = ${op.operatorId}`,
      );
      await audit(tx, 'operator.code_failed');
      return {
        ok: false,
        error: new OperatorError('code_invalid', { attemptsLeft: OPERATOR_MAX_ATTEMPTS - failed }),
      };
    };

    if ('recoveryCode' in input) {
      if (enrolling) throw new OperatorError('wrong_state');
      const used = await tx.execute(
        sql`update operator_recovery_codes set used_at = ${now}
             where operator_id = ${op.operatorId} and code_hash = ${hashRecoveryCode(input.recoveryCode)}
               and used_at is null
         returning id`,
      );
      if (!used.rows[0]) return fail();
      // A recovery code works while locked and clears the lock (UC-02 3c, as for members).
      await tx.execute(
        sql`update operators set failed_attempts = 0, locked_until = null where id = ${op.operatorId}`,
      );
      await operatorAudit(tx, {
        actor: 'operator',
        operatorId: op.operatorId,
        action: 'operator.recovery_code_used',
        ip,
      });
      return { ok: true, value: await onPass(tx, 'recovery', now) };
    }
    if (locked)
      return {
        ok: false,
        error: new OperatorError('locked', { until: new Date(o.locked_until!) }),
      };
    const secret = await deps.sealer.open(
      new Uint8Array(o.totp_secret_ciphertext),
      o.totp_key_ref,
      aad(op.operatorId),
    );
    const last = o.last_used_step === null ? null : Number(o.last_used_step);
    const check = verifyTotp(secret, input.code, now, last);
    if (!check.ok) return fail();
    await tx.execute(
      sql`update operators set failed_attempts = 0, locked_until = null, last_used_step = ${check.step}
           where id = ${op.operatorId}`,
    );
    return { ok: true, value: await onPass(tx, 'totp', now) };
  });
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

/** Confirms the authenticator: 10 recovery codes (shown once); this session is `ok`. */
export async function confirmOperatorEnrolment(
  deps: OperatorTwoStepDeps,
  op: OperatorAuth,
  code: string,
  ip?: string | null,
): Promise<string[]> {
  need(op, 'enrol');
  return checkFactor(deps, op, { code }, true, ip, async (tx, _m, now) => {
    await tx.execute(sql`update operators set totp_confirmed_at = ${now}, last_sign_in_at = ${now}
                          where id = ${op.operatorId}`);
    await tx.execute(
      sql`update operator_sessions set two_step_at = ${now}, step_up_at = ${now} where id = ${op.sessionId}`,
    );
    const codes = await storeRecoveryCodes(tx, op.operatorId, now);
    await operatorAudit(tx, {
      actor: 'operator',
      operatorId: op.operatorId,
      action: 'operator.enrolled',
      ip,
    });
    return codes;
  });
}

async function codesLeft(tx: Tx, operatorId: string): Promise<number> {
  const { rows } = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n from operator_recovery_codes where operator_id = ${operatorId} and used_at is null`,
  );
  return rows[0]!.n;
}

/** The sign-in challenge: opens the session for everything (and counts as a step-up). */
export async function passOperatorChallenge(
  deps: OperatorTwoStepDeps,
  op: OperatorAuth,
  input: SecondFactor,
  ip?: string | null,
): Promise<{ recoveryCodesLeft: number }> {
  need(op, 'challenge');
  return checkFactor(deps, op, input, false, ip, async (tx, method, now) => {
    await tx.execute(
      sql`update operator_sessions set two_step_at = ${now}, step_up_at = ${now} where id = ${op.sessionId}`,
    );
    await tx.execute(
      sql`update operators set last_sign_in_at = ${now} where id = ${op.operatorId}`,
    );
    await operatorAudit(tx, {
      actor: 'operator',
      operatorId: op.operatorId,
      action: 'operator.signed_in',
      detail: { method },
      ip,
    });
    return { recoveryCodesLeft: await codesLeft(tx, op.operatorId) };
  });
}

/** Step-up (D4): a fresh code makes tenant changes possible for 10 minutes. */
export async function operatorStepUp(
  deps: OperatorTwoStepDeps,
  op: OperatorAuth,
  input: SecondFactor,
  ip?: string | null,
): Promise<{ stepUpUntil: Date }> {
  need(op, 'ok');
  return checkFactor(deps, op, input, false, ip, async (tx, method, now) => {
    await tx.execute(
      sql`update operator_sessions set step_up_at = ${now} where id = ${op.sessionId}`,
    );
    await operatorAudit(tx, {
      actor: 'operator',
      operatorId: op.operatorId,
      action: 'operator.step_up',
      detail: { method },
      ip,
    });
    return { stepUpUntil: new Date(now.getTime() + STEP_UP_MINUTES * MIN) };
  });
}

export function requireOperatorStepUp(op: OperatorAuth): void {
  if (op.state !== 'ok') throw new OperatorError('wrong_state');
  if (!op.stepUpFresh) throw new OperatorError('step_up_required');
}

/** New recovery codes (step-up fresh); every old one stops working. */
export async function regenerateOperatorRecoveryCodes(
  deps: OperatorTwoStepDeps,
  op: OperatorAuth,
  ip?: string | null,
): Promise<string[]> {
  requireOperatorStepUp(op);
  return deps.opDb.db.transaction(async (tx) => {
    const codes = await storeRecoveryCodes(tx, op.operatorId, nowOf(deps));
    await operatorAudit(tx, {
      actor: 'operator',
      operatorId: op.operatorId,
      action: 'operator.recovery_codes_regenerated',
      ip,
    });
    return codes;
  });
}
