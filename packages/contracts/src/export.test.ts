import { describe, expect, it } from 'vitest';
import {
  EXPORT_STEPS,
  ExportDeleteJob,
  ExportEmptyBody,
  ExportOverview,
  TenantExport,
  TenantExportJob,
} from './index.js';

const id = '7f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const at = '2026-11-30T02:00:00.000Z';

describe('tenant export contracts (FEAT-062 §3)', () => {
  it('parses a ready export and an overview', () => {
    const e = {
      id,
      status: 'ready',
      step: null,
      progress: null,
      requestedAt: at,
      requestedBy: { id, name: 'Former member' },
      startedAt: at,
      readyAt: at,
      expiresAt: at,
      bytes: 1024,
      counts: {
        facts: 1,
        sources: 1,
        conversations: 2,
        messages: 3,
        attachments: 0,
        contacts: 1,
        leads: 1,
        consents: 2,
        auditEntries: 10,
        files: 1,
      },
      failure: null,
      downloads: 0,
    };
    expect(TenantExport.parse(e)).toEqual(e);
    expect(
      ExportOverview.parse({ latest: e, requestsLeft: 2, nextRequestAt: null }).latest,
    ).toEqual(e);
    expect(
      ExportOverview.safeParse({ latest: null, requestsLeft: 4, nextRequestAt: null }).success,
    ).toBe(false);
    expect(TenantExport.safeParse({ ...e, step: 'nope' }).success).toBe(false);
    expect(EXPORT_STEPS.at(-1)).toBe('finishing');
  });

  it('takes an empty body only and parses both jobs', () => {
    expect(ExportEmptyBody.safeParse({}).success).toBe(true);
    expect(ExportEmptyBody.safeParse({ tenantId: id }).success).toBe(false);
    expect(TenantExportJob.parse({ kind: 'tenant_export', tenantId: id, exportId: id }).kind).toBe(
      'tenant_export',
    );
    expect(
      ExportDeleteJob.safeParse({ kind: 'export_delete', tenantId: id, exportId: id, key: '' })
        .success,
    ).toBe(false);
  });
});
