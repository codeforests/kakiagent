import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LEGAL_DOCUMENTS,
  LEGAL_NOTICE_KINDS,
  LegalVersionLabel,
  OPS_AUDIT_ACTIONS,
  OpsLegalPublish,
  TermsAcceptBody,
} from './index.js';

const migration = readFileSync(
  fileURLToPath(new URL('../../db/drizzle/0071_legal_documents.sql', import.meta.url)),
  'utf8',
);
const list = (constraint: string) => {
  const m = migration.match(new RegExp(`"${constraint}" CHECK \\(([^\\n]*)`));
  return [...(m?.[1] ?? '').matchAll(/'([a-z_.]+)'/g)].map((x) => x[1]);
};

describe('legal document contracts (FEAT-073 §3)', () => {
  it('mirrors the 0071 checks', () => {
    expect(list('legal_documents_document_ck')).toEqual([...LEGAL_DOCUMENTS]);
    expect(list('legal_notices_kind_ck')).toEqual([...LEGAL_NOTICE_KINDS]);
    expect(list('operator_audit_action_ck')).toEqual([...OPS_AUDIT_ACTIONS]);
  });

  it('accepts version labels of letters, digits, dots and dashes only', () => {
    for (const v of ['2027-01-15', 'v2.1', 'A']) expect(LegalVersionLabel.parse(v)).toBe(v);
    for (const v of ['', '-1', 'v 2', 'x'.repeat(33), 'v2/1'])
      expect(LegalVersionLabel.safeParse(v).success).toBe(false);
  });

  it('needs the material flag for terms and refuses text for the sub-processor list', () => {
    const base = { version: 'v2', summary: 'Clearer refunds.', effectiveOn: '2027-02-01' };
    expect(OpsLegalPublish.safeParse({ ...base, document: 'tos' }).success).toBe(false);
    expect(OpsLegalPublish.safeParse({ ...base, document: 'tos', material: true }).success).toBe(
      true,
    );
    expect(OpsLegalPublish.safeParse({ ...base, document: 'subprocessors' }).success).toBe(true);
    expect(
      OpsLegalPublish.safeParse({ ...base, document: 'subprocessors', body: 'x' }).success,
    ).toBe(false);
    expect(
      OpsLegalPublish.safeParse({ ...base, document: 'tos', material: false, extra: 1 }).success,
    ).toBe(false);
  });

  it('accepts one to three terms documents', () => {
    expect(TermsAcceptBody.safeParse({ versions: [] }).success).toBe(false);
    expect(
      TermsAcceptBody.safeParse({ versions: [{ document: 'subprocessors', version: 'v2' }] })
        .success,
    ).toBe(false);
    expect(
      TermsAcceptBody.parse({ versions: [{ document: 'tos', version: 'v2' }] }).versions,
    ).toHaveLength(1);
  });
});
