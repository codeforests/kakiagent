import { sql, type ZoneDb } from '@kaki/db';
import { normaliseEmail } from '../email.js';
import { operatorAudit } from './audit.js';
import { OperatorError } from './errors.js';

/**
 * Operator management by CLI only (FEAT-070 §5.1, D5), each change audited with actor `cli`.
 * Disabling and resetting revoke every session; a reset operator enrols at the next sign-in.
 */
export async function addOperator(
  opDb: ZoneDb,
  rawEmail: string,
  rawName: string,
): Promise<{ id: string }> {
  const email = normaliseEmail(rawEmail);
  const name = rawName.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new OperatorError('invalid');
  if (name.length < 1 || name.length > 60) throw new OperatorError('invalid');
  return opDb.db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into operators (email, display_name) values (${email}, ${name})
          on conflict (email) do nothing returning id`,
    );
    const id = rows[0]?.id;
    if (!id) throw new OperatorError('exists');
    await operatorAudit(tx, { actor: 'cli', operatorId: id, action: 'operator.added' });
    return { id };
  });
}

async function byEmail(opDb: ZoneDb, rawEmail: string): Promise<string> {
  const { rows } = await opDb.db.execute<{ id: string }>(
    sql`select id from operators where email = ${normaliseEmail(rawEmail)}`,
  );
  if (!rows[0]) throw new OperatorError('not_found');
  return rows[0].id;
}

export async function disableOperator(opDb: ZoneDb, rawEmail: string): Promise<void> {
  const id = await byEmail(opDb, rawEmail);
  await opDb.db.transaction(async (tx) => {
    await tx.execute(sql`update operators set status = 'disabled' where id = ${id}`);
    await tx.execute(
      sql`update operator_sessions set revoked_at = now() where operator_id = ${id} and revoked_at is null`,
    );
    await operatorAudit(tx, { actor: 'cli', operatorId: id, action: 'operator.disabled' });
  });
}

export async function resetOperatorTwoStep(opDb: ZoneDb, rawEmail: string): Promise<void> {
  const id = await byEmail(opDb, rawEmail);
  await opDb.db.transaction(async (tx) => {
    await tx.execute(
      sql`update operators set totp_secret_ciphertext = null, totp_key_ref = null,
            totp_confirmed_at = null, last_used_step = null, failed_attempts = 0, locked_until = null
          where id = ${id}`,
    );
    await tx.execute(sql`delete from operator_recovery_codes where operator_id = ${id}`);
    await tx.execute(
      sql`update operator_sessions set revoked_at = now() where operator_id = ${id} and revoked_at is null`,
    );
    await operatorAudit(tx, { actor: 'cli', operatorId: id, action: 'operator.two_step_reset' });
  });
}
