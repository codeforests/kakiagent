/** Tenant administration errors (FEAT-070 §5.2); the API maps them to `OPS_ERRORS` codes. */
export class TenantNotFoundError extends Error {
  override name = 'TenantNotFoundError';
}
export class SamePlanError extends Error {
  override name = 'SamePlanError';
}
export class AlreadySuspendedError extends Error {
  override name = 'AlreadySuspendedError';
}
export class NotSuspendedError extends Error {
  override name = 'NotSuspendedError';
}
/** Plan and suspension changes wait while the business is scheduled for deletion (FEAT-010 D12). */
export class TenantDeletingError extends Error {
  override name = 'TenantDeletingError';
}
