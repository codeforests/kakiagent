/**
 * `pnpm operator:add <email> <name>`, `pnpm operator:disable <email>`,
 * `pnpm operator:reset-two-step <email>` (FEAT-070 §5.1, D5): the only way to manage Platform
 * Operators. Runs with `OPERATOR_DATABASE_URL` (packages/identity/.env locally; a one-off task
 * with the operator database credentials in production). Each change is audited (actor `cli`).
 * Exit 0 done, 1 refused (exists, unknown, invalid), 2 usage or connection error.
 */
import { existsSync } from 'node:fs';
import { createZoneDb } from '@kaki/db';
import {
  addOperator,
  disableOperator,
  OperatorError,
  resetOperatorTwoStep,
} from '../src/operators/index.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const USAGE =
  'usage: operator add <email> <name> | operator disable <email> | operator reset-two-step <email>';
const [command, email, ...nameParts] = process.argv.slice(2);
const url = process.env.OPERATOR_DATABASE_URL;
if (!url) {
  console.error('operator: OPERATOR_DATABASE_URL is not set');
  process.exit(2);
}
if (!email || (command === 'add' && nameParts.length === 0)) {
  console.error(USAGE);
  process.exit(2);
}

const opDb = createZoneDb('operator', url, 1);
let code = 0;
try {
  if (command === 'add') {
    const { id } = await addOperator(opDb, email, nameParts.join(' '));
    console.log(`operator added: ${id} (enrols an authenticator at the first sign-in)`);
  } else if (command === 'disable') {
    await disableOperator(opDb, email);
    console.log('operator disabled; their sessions are revoked');
  } else if (command === 'reset-two-step') {
    await resetOperatorTwoStep(opDb, email);
    console.log('two-step reset; their sessions are revoked and the next sign-in enrols');
  } else {
    console.error(USAGE);
    code = 2;
  }
} catch (err) {
  if (err instanceof OperatorError) {
    console.error(`operator: ${err.code}`);
    code = 1;
  } else {
    console.error('operator: failed', err instanceof Error ? err.message : err);
    code = 2;
  }
} finally {
  await opDb.pool.end();
}
process.exit(code);
