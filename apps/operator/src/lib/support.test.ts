import type { Fact, OpsTenantDetail } from '@kaki/contracts';
import { describe, expect, it } from 'vitest';
import { OpsApiError } from './api.ts';
import {
  areasText,
  authorText,
  endedOf,
  factName,
  factValue,
  openConflictText,
  sizeText,
  supportCardState,
} from './support.ts';

const grant = {
  id: '00000000-0000-4000-8000-000000000001',
  areas: ['conversations' as const],
  grantedAt: '2026-12-03T06:00:00.000Z',
  expiresAt: '2026-12-03T10:00:00.000Z',
  grantedByName: 'Mei Ling',
  operator: null,
};
type T = Pick<OpsTenantDetail, 'status' | 'support'>;

describe('support session texts (FEAT-063 ui-design)', () => {
  it('maps support_ended reasons and area_not_granted to sentences', () => {
    const ended = (reason: string) =>
      endedOf(new OpsApiError(403, 'support_ended', 'x', { reason }));
    expect(ended('revoked')).toBe('The business revoked access.');
    expect(ended('expired')).toBe('The access period is over.');
    expect(ended('idle')).toBe('Ended after 30 minutes without activity.');
    expect(ended('signed_out')).toBe('You signed out.');
    expect(ended('operator')).toBe('You ended this session.');
    expect(ended('no_session')).toBe("You don't have a support session for this business.");
    expect(endedOf(new OpsApiError(403, 'area_not_granted', 'x'))).toBe(
      "The business didn't grant access to this area.",
    );
    expect(endedOf(new OpsApiError(409, 'tenant_suspended', 'x'))).toBe(
      'Not available while the account is suspended.',
    );
    expect(endedOf(new OpsApiError(500, 'error', 'x'))).toBeNull();
    expect(endedOf(new Error('network'))).toBeNull();
  });

  it('works out the tenant card state', () => {
    expect(
      supportCardState({ status: 'active', support: { grant: null, mySession: null } }),
    ).toEqual({
      kind: 'none',
    });
    expect(supportCardState({ status: 'active' } as T).kind).toBe('none');
    expect(supportCardState({ status: 'active', support: { grant, mySession: null } }).kind).toBe(
      'open',
    );
    expect(
      supportCardState({ status: 'suspended', support: { grant, mySession: null } }).kind,
    ).toBe('suspended');
    expect(
      supportCardState({
        status: 'active',
        support: { grant: { ...grant, operator: { id: grant.id, name: 'Sam' } }, mySession: null },
      }),
    ).toEqual({ kind: 'in_use', by: 'Sam' });
    expect(
      supportCardState({
        status: 'active',
        support: {
          grant: { ...grant, operator: { id: grant.id, name: 'Me' } },
          mySession: { id: grant.id, startedAt: grant.grantedAt },
        },
      }).kind,
    ).toBe('mine');
  });

  it('words the 409s when opening a session', () => {
    expect(openConflictText(new OpsApiError(409, 'grant_in_use', 'x'))).toMatch(/Another operator/);
    expect(openConflictText(new OpsApiError(409, 'no_grant', 'x'))).toMatch(/no longer/);
    expect(openConflictText(new OpsApiError(409, 'tenant_suspended', 'x'))).toMatch(/suspended/);
    expect(openConflictText(new OpsApiError(500, 'error', 'x'))).toBeNull();
  });

  it('labels areas, authors, facts and sizes', () => {
    expect(areasText(['knowledge', 'conversations'])).toBe('conversations and knowledge');
    expect(areasText(['knowledge'])).toBe('knowledge');
    expect(authorText({ author: 'staff' })).toBe('A team member');
    expect(authorText({ author: 'agent' })).toBe('AI');
    const base = {
      id: grant.id,
      status: 'approved' as const,
      version: 1,
      source: 'manual',
      updatedAt: grant.grantedAt,
      validFrom: null,
      validUntil: null,
      sourceId: null,
      confidence: null,
      provenance: null,
    };
    const product = {
      ...base,
      type: 'product',
      value: { name: 'Pandan cake', price: '28.00', unit: 'whole' },
      gstTreatment: 'inclusive',
    } as unknown as Fact;
    expect(factName(product)).toBe('Pandan cake');
    expect(factValue(product)).toBe('S$28.00 per whole');
    const faq = {
      ...base,
      type: 'faq',
      value: { question: 'Halal?', answer: 'a'.repeat(100) },
    } as unknown as Fact;
    expect(factName(faq)).toBe('Halal?');
    expect(factValue(faq)).toHaveLength(80);
    expect(sizeText(2048)).toBe('2 KB');
    expect(sizeText(1_258_291)).toBe('1.2 MB');
  });
});
