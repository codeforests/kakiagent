export { registrySnapshot, snapshotDiff, snapshotsEqual } from './diff.js';
export {
  renderLegalNotice,
  renderLegalWithdrawal,
  type LegalNoticeInput,
  type RenderedNotice,
} from './notice.js';
export {
  addDays,
  dayText,
  earliestEffective,
  effectiveAtOf,
  needsNotice,
  sgtDay,
} from './rules.js';
export {
  acceptTerms,
  TERMS_DOCS,
  TermsChangedError,
  termsInForce,
  termsStatus,
  versionCode,
} from './status.js';
export {
  allVersions,
  currentTermsVersions,
  effectiveDpa,
  effectiveOn,
  effectiveSnapshot,
  inEffect,
  LEGAL_TITLES,
  legalVersions,
  scheduledOf,
  statusOf,
  versionById,
  versionByLabel,
  type DocumentVersions,
  type LegalVersion,
} from './versions.js';
