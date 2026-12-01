/** Platform Operators (ADR-020; FEAT-070 §5.1): `@kaki/identity/operators`. */
export { addOperator, disableOperator, resetOperatorTwoStep } from './admin.js';
export {
  assertOperatorAudit,
  listOperatorAudit,
  listOperators,
  OPS_AUDIT_PAGE,
  operatorAudit,
  OperatorAuditError,
  type OperatorAuditFilter,
  type OperatorAuditInput,
  type OperatorAuditRecord,
  type OpsAuditAction,
} from './audit.js';
export { OperatorError, type OperatorErrorCode } from './errors.js';
export {
  consumeOperatorLink,
  OPERATOR_LINK_MINUTES,
  OPERATOR_SESSION_HOURS,
  operatorLinkEmail,
  operatorLinkToken,
  operatorLinkUrl,
  requestOperatorLink,
  type OperatorLinkConfig,
  type SessionMeta,
} from './links.js';
export {
  authenticateOperator,
  OPERATOR_IDLE_MINUTES,
  signOutOperator,
  signOutOperatorEverywhere,
  STEP_UP_MINUTES,
  type OperatorAuth,
} from './sessions.js';
export {
  confirmOperatorEnrolment,
  OPERATOR_LOCK_MINUTES,
  OPERATOR_MAX_ATTEMPTS,
  operatorStepUp,
  passOperatorChallenge,
  regenerateOperatorRecoveryCodes,
  requireOperatorStepUp,
  startOperatorEnrolment,
  type OperatorTwoStepDeps,
  type SecondFactor,
} from './two-step.js';
