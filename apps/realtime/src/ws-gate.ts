import { TenantSuspendedEvent, WS_TENANT_SUSPENDED } from '@kaki/contracts';
import type { AuthContext } from '@kaki/identity';

export interface WsClose {
  code: number;
  reason: string;
}

/**
 * Why a dashboard socket is refused, in order, or null to accept it: two-step owed (FEAT-006
 * §5.3), no workspace, or a suspended tenant (FEAT-070 §5.5).
 */
export function wsRefusal(
  auth: Pick<AuthContext, 'mfa' | 'tenantId' | 'tenantStatus'>,
): WsClose | null {
  if (auth.mfa === 'challenge') return { code: 4401, reason: 'mfa_required' };
  if (auth.mfa === 'enrol') return { code: 4403, reason: 'mfa_enrolment_required' };
  if (!auth.tenantId) return { code: 4403, reason: 'no_workspace' };
  if (auth.tenantStatus === 'suspended') return { ...WS_TENANT_SUSPENDED };
  return null;
}

/** The close for an event on the tenant's inbox channel: 4403 on `tenant_suspended`. */
export function closeForInboxEvent(e: unknown): WsClose | null {
  return TenantSuspendedEvent.safeParse(e).success ? { ...WS_TENANT_SUSPENDED } : null;
}
