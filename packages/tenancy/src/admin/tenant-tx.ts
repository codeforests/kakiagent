import { withTenant, type Tx, type ZoneDb } from '@kaki/db';
import { TenantNotFoundError } from './errors.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The tenant's context on the operator zone; a malformed ID is `TenantNotFoundError`. */
export async function inTenant<T>(opDb: ZoneDb, tenantId: string, fn: (tx: Tx) => Promise<T>) {
  // A malformed ID can't name a tenant; checked here so Postgres never sees it.
  if (!UUID_RE.test(tenantId)) throw new TenantNotFoundError();
  return withTenant(opDb, tenantId, fn);
}

/** Who made an operator change (the operator and their IP for the operator audit). */
export interface OperatorActor {
  operatorId: string;
  ip?: string | null | undefined;
}
