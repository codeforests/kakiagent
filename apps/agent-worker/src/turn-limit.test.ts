import { memoryRateLimiter } from '@kaki/platform';
import { describe, expect, it } from 'vitest';
import { turnLimiterFrom } from './turn-limit.js';

describe('turnLimiterFrom (FEAT-071 §5.2)', () => {
  it('allows perMinute turns per conversation per minute', async () => {
    let t = 0;
    const limit = turnLimiterFrom(
      memoryRateLimiter(() => t),
      3,
    );
    for (let i = 0; i < 3; i++) expect(await limit.allow('t', 'c1')).toBe(true);
    expect(await limit.allow('t', 'c1')).toBe(false);
    expect(await limit.allow('t', 'c2')).toBe(true);
    t += 60_000;
    expect(await limit.allow('t', 'c1')).toBe(true);
  });
});
