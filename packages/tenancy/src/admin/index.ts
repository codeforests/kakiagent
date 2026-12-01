/** Tenant administration for the operator console (DSH-06; FEAT-070 §5.2): `@kaki/tenancy/admin`. */
export {
  AlreadySuspendedError,
  NotSuspendedError,
  SamePlanError,
  TenantDeletingError,
  TenantNotFoundError,
} from './errors.js';
export {
  PLAN_FAIR_USE,
  PLAN_TIERS,
  planState,
  TRIAL_DAYS,
  type PlanState,
  type PlanTier,
} from './plans.js';
export { listTenants, tenantDetail } from './read.js';
export { changePlan, suspendTenant, unsuspendTenant, type OperatorActor } from './write.js';
