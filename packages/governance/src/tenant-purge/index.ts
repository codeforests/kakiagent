/** Tenant deletion's purge and timer (AUTH-07; FEAT-010 §5.3): `@kaki/governance/tenant-purge`. */
export {
  ARCHIVE_RETENTION_DAYS,
  archiveKey,
  runTenantPurge,
  type TenantPurgeDeps,
  type TenantPurgeOutcome,
} from './run.js';
export {
  createS3ArchiveStore,
  createS3ObjectPurgeStore,
  TENANT_OBJECT_PREFIXES,
  type ArchiveStore,
  type ObjectPurgeStore,
  type TenantBucket,
} from './stores.js';
export { sweepTenantDeletions } from './sweep.js';
