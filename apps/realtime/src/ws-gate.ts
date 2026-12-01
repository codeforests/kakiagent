import { TENANT_SUSPENDED_CLOSE, TenantDeletingEvent, TenantSuspendedEvent } from '@kaki/contracts';
import type { AuthContext } from '@kaki/identity';

export interface WsClose {
  code: number;
  reason: string;
}

const SUSPENDED: WsClose = { code: TENANT_SUSPENDED_CLOSE, reason: 'tenant_suspended' };
/** FEAT-010 §3: the same code, its own reason. */
const DELETING: WsClose = { code: TENANT_SUSPENDED_CLOSE, reason: 'tenant_deleting' };

/**
 * Why a dashboard socket is refused, in order, or null to accept it: two-step owed (FEAT-006
 * §5.3), no workspace, a suspended tenant (FEAT-070 §5.5) or one scheduled for deletion
 * (FEAT-010 §3).
 */
export function wsRefusal(
  auth: Pick<AuthContext, 'mfa' | 'tenantId' | 'tenantStatus'>,
): WsClose | null {
  if (auth.mfa === 'challenge') return { code: 4401, reason: 'mfa_required' };
  if (auth.mfa === 'enrol') return { code: 4403, reason: 'mfa_enrolment_required' };
  if (!auth.tenantId) return { code: 4403, reason: 'no_workspace' };
  if (auth.tenantStatus === 'suspended') return { ...SUSPENDED };
  if (auth.tenantStatus === 'deleting') return { ...DELETING };
  return null;
}

/** The close for an event on the tenant's inbox channel: 4403 on `tenant_suspended` or `tenant_deleting`. */
export function closeForInboxEvent(e: unknown): WsClose | null {
  if (TenantSuspendedEvent.safeParse(e).success) return { ...SUSPENDED };
  if (TenantDeletingEvent.safeParse(e).success) return { ...DELETING };
  return null;
}
