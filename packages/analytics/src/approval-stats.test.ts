/** `editChangesOf` (FEAT-066 AC-8, D9): what staff changed when they edited. */
import { describe, expect, it } from 'vitest';
import { editChangesOf } from './approval-stats.js';

const F1 = '00000000-0000-4000-8000-000000000001';
const F2 = '00000000-0000-4000-8000-000000000002';
const line = (
  o: Partial<{
    factId: string | null;
    label: string;
    quantity: number;
    unitPriceCents: number;
  }> = {},
) => ({
  factId: F1,
  factVersion: 1,
  label: 'Cake',
  unit: null,
  quantity: 1,
  unitPriceCents: 4500,
  ...o,
});
const terms = (o: Partial<{ lines: unknown[]; discountPct: number; note: string }> = {}) => ({
  lines: [line()],
  discountPct: 0,
  note: 'Ready Friday',
  ...o,
});
const changes = (a: unknown, b: unknown) => [...editChangesOf(a, b)].sort();

describe('editChangesOf', () => {
  it('finds each kind of change', () => {
    expect(changes(terms(), terms({ lines: [line({ unitPriceCents: 4000 })] }))).toEqual(['price']);
    expect(changes(terms(), terms({ lines: [line({ quantity: 2 })] }))).toEqual(['quantity']);
    expect(changes(terms(), terms({ lines: [line(), line({ factId: F2 })] }))).toEqual(['items']);
    expect(changes(terms(), terms({ discountPct: 10 }))).toEqual(['discount']);
    expect(changes(terms(), terms({ note: 'Ready Saturday' }))).toEqual(['note']);
  });

  it('keys lines without a fact by label, and counts each kind once', () => {
    const a = terms({ lines: [line({ factId: null, label: 'Custom' }), line()] });
    const b = terms({
      lines: [
        line({ factId: null, label: 'Custom', quantity: 3 }),
        line({ quantity: 2, unitPriceCents: 1 }),
      ],
    });
    expect(changes(a, b)).toEqual(['price', 'quantity']);
    expect(changes(a, terms({ lines: [line({ factId: null, label: 'Other' }), line()] }))).toEqual([
      'items',
    ]);
  });

  it('finds nothing for an edit that changed nothing, whitespace in the note, or unparsable terms', () => {
    expect(changes(terms(), terms({ note: '  Ready Friday ' }))).toEqual([]);
    expect(changes({}, terms({ discountPct: 5 }))).toEqual([]);
    expect(changes(terms(), null)).toEqual([]);
  });
});
