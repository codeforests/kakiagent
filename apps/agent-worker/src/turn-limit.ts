import type { RateLimiter } from '@kaki/platform';

/**
 * The per-conversation turn limit (GOV-13; FEAT-071 §5.2, D2): `rl:turn:<conversationId>`,
 * `perMinute` visitor turns per 60 s across every channel. A Valkey error propagates, and the turn
 * treats a thrown limiter as allowed (D6).
 */
export function turnLimiterFrom(rl: RateLimiter, perMinute: number) {
  return {
    async allow(_tenantId: string, conversationId: string): Promise<boolean> {
      return (await rl.hit(`rl:turn:${conversationId}`, perMinute, 60_000)).allowed;
    },
  };
}
