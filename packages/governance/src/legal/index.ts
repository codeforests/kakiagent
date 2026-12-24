export { normalizeSnapshot, registrySnapshot, snapshotDiff, snapshotsEqual } from './diff.js';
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
export { LEGAL_HISTORY_MAX, opsLegalOverview, opsLegalVersion } from './ops-view.js';
export {
  firstNonWinAnsi,
  LegalPublishError,
  publishLegalVersion,
  withdrawLegalVersion,
  type PublishContext,
} from './publish.js';
export { LEGAL_SEND_BATCH, sendLegalNotices, type LegalSendResult } from './send.js';
