/** Support access grants and sessions (DSH-06, UC-33; FEAT-063 §5.1): `@kaki/identity/support`. */
export { SupportError, type SupportErrorCode } from './errors.js';
export {
  createGrant,
  liveGrant,
  revokeGrant,
  SUPPORT_AREAS,
  SUPPORT_HISTORY,
  SUPPORT_HOURS,
  SUPPORT_IDLE_MINUTES,
  supportView,
  type NameResolver,
  type SupportArea,
  type SupportEndReason,
  type SupportGrantRecord,
  type SupportGrantSessionRecord,
  type SupportHours,
} from './grants.js';
export {
  auditSupportRead,
  closeSupportSessionsOnSignOut,
  endSupportSession,
  startSupportSession,
  SUPPORT_VIEWS,
  supportSessionState,
  touchSupportSession,
  type OpenSupportSession,
  type SupportActor,
  type SupportSessionState,
  type SupportViewKind,
} from './sessions.js';
