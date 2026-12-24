/** Tenant administration for the operator console (DSH-06; FEAT-070 §5.2): `@kaki/tenancy/admin`. */
export {
  AlreadySuspendedError,
  NotSuspendedError,
  SamePlanError,
  TenantDeletingError,
  TenantNotFoundError,
} from './errors.js';
export {
  DOWNGRADE_NOTICE_DAYS,
  fitsPlan,
  lowerLimit,
  PLAN_FAIR_USE,
  PLAN_FEATURES,
  PLAN_LIMITS,
  PLAN_METRICS,
  PLAN_TIERS,
  planLimit,
  planState,
  TRIAL_DAYS,
  USAGE_ALERT_LEVELS,
  type LimitedMetric,
  type PlanFeature,
  type PlanMetric,
  type PlanState,
  type PlanTier,
} from './plans.js';
export { listTenants, tenantDetail } from './read.js';
export { changePlan, suspendTenant, unsuspendTenant, type OperatorActor } from './write.js';
export { cancelPending, planPreview } from './downgrade.js';
export { acknowledgeAlert, AlertNotFoundError, listAlerts } from './alerts.js';
export {
  addIncidentTenants,
  assessIncidentTenant,
  getIncident,
  INCIDENT_ERROR_CODES,
  IncidentError,
  listIncidents,
  noteIncident,
  previewIncidentNotice,
  queueIncidentNotice,
  recordIncident,
  setIncidentStatus,
  updateIncident,
  type IncidentErrorCode,
} from './incidents.js';
