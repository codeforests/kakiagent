import { describe, expect, it } from 'vitest';
import {
  RETENTION_DEFAULT_MONTHS,
  RETENTION_MONTHS,
  RetentionBody,
  RetentionObjectsJob,
  RetentionPreviewQuery,
} from './index.js';

describe('retention contracts (FEAT-059 §3)', () => {
  it('accepts only the listed periods (D5)', () => {
    expect(RETENTION_MONTHS).toContain(RETENTION_DEFAULT_MONTHS);
    for (const m of RETENTION_MONTHS)
      expect(
        RetentionBody.safeParse({ version: 0, conversationMonths: m, leadMonths: m }).success,
      ).toBe(true);
    for (const m of [0, 1, 5, 25, 121, 24.5, -24])
      expect(
        RetentionBody.safeParse({ version: 1, conversationMonths: m, leadMonths: 24 }).success,
      ).toBe(false);
    expect(
      RetentionBody.safeParse({ version: 1, conversationMonths: 24, leadMonths: 24, x: 1 })
        .success,
    ).toBe(false);
  });
  it('the preview query takes the periods as text', () => {
    expect(RetentionPreviewQuery.parse({ conversationMonths: '6', leadMonths: '120' })).toEqual({
      conversationMonths: 6,
      leadMonths: 120,
    });
    expect(
      RetentionPreviewQuery.safeParse({ conversationMonths: '25', leadMonths: '24' }).success,
    ).toBe(false);
    expect(
      RetentionPreviewQuery.safeParse({ conversationMonths: '6e0', leadMonths: '24' }).success,
    ).toBe(false);
  });
  it('an objects job carries 1 to 1,000 keys', () => {
    const job = { kind: 'retention_objects', tenantId: crypto.randomUUID(), keys: ['a'] };
    expect(RetentionObjectsJob.safeParse(job).success).toBe(true);
    expect(RetentionObjectsJob.safeParse({ ...job, keys: [] }).success).toBe(false);
    expect(
      RetentionObjectsJob.safeParse({ ...job, keys: Array.from({ length: 1001 }, () => 'k') })
        .success,
    ).toBe(false);
  });
});
