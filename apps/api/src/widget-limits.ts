import type { RateLimited } from '@kaki/contracts';
import { isSuspect, parseSignals } from '@kaki/contracts/signals';
import { sql, withTenant, type ZoneDb } from '@kaki/db';
import type { RateLimiter } from '@kaki/platform';

/**
 * Widget limits and abuse flags (GOV-13; FEAT-071 §5.1, D1, D3, D5, D6). Runs in the api before
 * anything is stored, so refused traffic costs no write and no model call. Keys hold IDs only.
 */

export interface WidgetLimitConfig {
  WIDGET_MESSAGES_PER_MIN: number;
  WIDGET_NEW_CONVERSATIONS_PER_MIN: number;
  ABUSE_MESSAGE_REFUSALS_PER_HOUR: number;
  ABUSE_SUSPECTS_PER_HOUR: number;
}

interface Log {
  error(obj: object, msg: string): void;
}

interface Claims {
  /** Tenant. */
  t: string;
  /** Visitor. */
  v: string;
}

const MINUTE = 60_000;
/** Hour counters outlive their SGT hour a little, so a late refusal still finds them. */
const HOUR_WINDOW = 2 * 3_600_000;
const SGT_OFFSET = 8 * 3_600_000;
const UNLIMITED = Number.MAX_SAFE_INTEGER;
/** Past the threshold, counts are written on each of the next 50 and then every 50th (bounded writes). */
const UPDATE_EVERY = 50;

export const RATE_LIMITED_MESSAGE =
  "You're sending messages faster than we can answer. Please wait a minute, then try again.";

/** `YYYY-MM-DDTHH` of the Singapore hour (the alert's bucket). */
export function sgtHour(now: Date): string {
  return new Date(now.getTime() + SGT_OFFSET).toISOString().slice(0, 13);
}

function refusal(resetMs: number): RateLimited {
  return {
    error: 'rate_limited',
    message: RATE_LIMITED_MESSAGE,
    retryAfterSeconds: Math.min(3600, Math.max(1, Math.ceil(resetMs / 1000))),
  };
}

const dueUpdate = (count: number, threshold: number) =>
  count >= threshold && (count - threshold < UPDATE_EVERY || count % UPDATE_EVERY === 0);

export function createWidgetLimits(deps: {
  rateLimiter: RateLimiter;
  visitorDb: ZoneDb;
  config: WidgetLimitConfig;
  logger: Log;
  now?: () => Date;
}) {
  const { rateLimiter: rl, visitorDb, config, logger } = deps;
  const now = deps.now ?? (() => new Date());

  /** Never fails the request: a failed flag is logged and the next one tries again. */
  async function raise(
    kind: 'conversation_limit' | 'message_limit' | 'automation_suspect',
    tenantId: string,
    hour: string,
    detail: Record<string, number | string>,
  ) {
    try {
      await withTenant(visitorDb, tenantId, (tx) =>
        tx.execute(
          sql`select ops_raise_alert(${kind}, ${tenantId}::uuid, ${`${kind}:${tenantId}:${hour}`},
                                     ${JSON.stringify(detail)}::jsonb)`,
        ),
      );
    } catch (err) {
      logger.error({ err, kind, tenantId }, 'abuse flag not raised');
    }
  }

  /** The limiter's answer, or null (allow) when Valkey fails (D6: fail open). */
  async function hit(key: string, limit: number, windowMs: number) {
    try {
      return await rl.hit(key, limit, windowMs);
    } catch (err) {
      logger.error(
        { err, key: key.split(':').slice(0, 2).join(':') },
        'widget limiter failed; allowing',
      );
      return null;
    }
  }

  async function flagConversationRefusal(t: string) {
    const hour = sgtHour(now());
    const n = await hit(`rl:wcx:${t}:${hour}`, UNLIMITED, HOUR_WINDOW);
    if (n && dueUpdate(n.count, 1))
      await raise('conversation_limit', t, hour, { hour, refused: n.count });
  }

  async function flagMessageRefusal(c: Claims) {
    const hour = sgtHour(now());
    const n = await hit(`rl:wmx:${c.t}:${hour}`, UNLIMITED, HOUR_WINDOW);
    const first = await hit(`rl:wmv:${c.t}:${hour}:${c.v}`, 1, HOUR_WINDOW);
    let visitors: number;
    try {
      visitors =
        first?.count === 1
          ? (await rl.hit(`rl:wmvn:${c.t}:${hour}`, UNLIMITED, HOUR_WINDOW)).count
          : await rl.peek(`rl:wmvn:${c.t}:${hour}`);
    } catch {
      visitors = 1;
    }
    if (n && dueUpdate(n.count, config.ABUSE_MESSAGE_REFUSALS_PER_HOUR))
      await raise('message_limit', c.t, hour, {
        hour,
        refused: n.count,
        visitors: Math.max(1, visitors),
      });
  }

  return {
    /** Before a new widget conversation: null to go ahead, or the 429 body. */
    async limitConversation(c: Claims): Promise<RateLimited | null> {
      const r = await hit(`rl:wc:${c.t}`, config.WIDGET_NEW_CONVERSATIONS_PER_MIN, MINUTE);
      if (!r || r.allowed) return null;
      await flagConversationRefusal(c.t);
      return refusal(r.resetMs);
    },

    /** Before a widget message is stored: null to go ahead, or the 429 body. */
    async limitMessage(c: Claims): Promise<RateLimited | null> {
      const r = await hit(`rl:wm:${c.t}:${c.v}`, config.WIDGET_MESSAGES_PER_MIN, MINUTE);
      if (!r || r.allowed) return null;
      await flagMessageRefusal(c);
      return refusal(r.resetMs);
    },

    /**
     * After a conversation was created (D3): a suspect one (signals missing, unparsable, a
     * webdriver nobody typed in, or a send under 800 ms) is counted, never refused; the threshold
     * raises an `automation_suspect` flag and later ones update its count.
     */
    async countSuspect(c: Claims, signalsHeader: string | string[] | undefined): Promise<boolean> {
      const raw = Array.isArray(signalsHeader) ? signalsHeader[0] : signalsHeader;
      if (!isSuspect(parseSignals(raw))) return false;
      const hour = sgtHour(now());
      const n = await hit(`rl:bot:${c.t}:${hour}`, UNLIMITED, HOUR_WINDOW);
      if (n && dueUpdate(n.count, config.ABUSE_SUSPECTS_PER_HOUR))
        await raise('automation_suspect', c.t, hour, { hour, conversations: n.count });
      return true;
    },
  };
}

export type WidgetLimits = ReturnType<typeof createWidgetLimits>;
