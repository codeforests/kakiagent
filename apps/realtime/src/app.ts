import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import { MemberEvent, RealtimeEvent, SessionEndedEvent } from '@kaki/contracts';
import { ping, withTenant, type ZoneDb } from '@kaki/db';
import { authenticate, SESSION_COOKIE } from '@kaki/identity';
import { messagesSince, NotFoundError, toMessage } from '@kaki/inbox';
import { channels, TokenError, verifyToken, type Logger, type Subscriber } from '@kaki/platform';
import Fastify from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import { sseFrame } from './sse.js';
import { closeForInboxEvent, wsRefusal } from './ws-gate.js';

export interface Deps {
  config: Config;
  logger: Logger;
  dashboardDb: ZoneDb;
  visitorDb: ZoneDb;
  identityDb: ZoneDb;
  subscriber: Subscriber;
}

interface VisitorClaims {
  t: string;
  o: string;
  v: string;
  exp: number;
}

const StreamQuery = z.object({
  token: z.string(),
  after: z.coerce.number().int().min(0).optional(),
});

/**
 * The realtime role (ADR-017): holds SSE streams for the widget and WebSockets for the
 * dashboard. It is stateless: durability comes from Postgres, Valkey only notifies,
 * and every (re)connect replays from the database by sequence number.
 */
export async function buildApp(deps: Deps) {
  const { config, subscriber } = deps;
  const app = Fastify({ loggerInstance: deps.logger, trustProxy: true });
  await app.register(cookie);
  await app.register(websocket);

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_req, reply) => {
    const ok = await Promise.all([
      ping(deps.dashboardDb),
      ping(deps.visitorDb),
      subscriber.ping(),
    ]).then(
      (r) => r.every(Boolean),
      () => false,
    );
    return reply.code(ok ? 200 : 503).send({ status: ok ? 'ok' : 'unavailable' });
  });

  // ---- Widget: Server-Sent Events --------------------------------------------------
  // EventSource can't set headers, so the visitor token travels in the query string;
  // it is short-lived and bound to tenant, origin and visitor (ADR-016).
  app.get<{ Params: { id: string } }>('/widget/v1/conversations/:id/stream', async (req, reply) => {
    const parsed = StreamQuery.safeParse(req.query);
    const conversationId = req.params.id;
    let claims: VisitorClaims;
    try {
      if (!parsed.success || !/^[0-9a-f-]{36}$/i.test(conversationId))
        throw new TokenError('bad request');
      claims = verifyToken<VisitorClaims>(parsed.data.token, config.VISITOR_TOKEN_SECRET);
      if (req.headers.origin && req.headers.origin !== claims.o)
        throw new TokenError('origin mismatch');
    } catch {
      return reply.code(401).send({ error: 'unauthorized', message: 'Reconnect the chat' });
    }
    const lastEventId = Number(req.headers['last-event-id'] ?? parsed.data.after ?? 0) || 0;

    const raw = reply.raw;
    reply.hijack();
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'access-control-allow-origin': claims.o,
      vary: 'origin',
    });
    raw.write('retry: 3000\n\n');

    type StreamEvent = Extract<RealtimeEvent, { type: 'message' | 'segment' }>;
    let lastSent = lastEventId;
    const send = (event: StreamEvent) => {
      if (event.type === 'message') {
        if (event.message.seq <= lastSent) return;
        lastSent = event.message.seq;
      }
      raw.write(sseFrame(event));
    };

    // Subscribe first, then replay, so nothing committed in between is missed; `send`
    // drops anything already delivered.
    // Segments (FEAT-022) are forwarded live; one that arrives during the replay waits
    // behind it, and the stored message replaces it anyway.
    const buffered: StreamEvent[] = [];
    let replaying = true;
    const unsubscribe = await subscriber.subscribe(
      channels.conversation(claims.t, conversationId),
      (e) => {
        const parsedEvent = RealtimeEvent.safeParse(e);
        // Dashboard-only events (the inbox list, the kill-switch nudge, approvals) never reach visitors.
        if (
          !parsedEvent.success ||
          parsedEvent.data.type === 'conversation' ||
          parsedEvent.data.type === 'ai_status' ||
          parsedEvent.data.type === 'approval'
        )
          return;
        if (replaying) buffered.push(parsedEvent.data);
        else send(parsedEvent.data);
      },
    );
    const heartbeat = setInterval(() => raw.write(': ping\n\n'), config.SSE_HEARTBEAT_MS);
    req.raw.on('close', () => {
      clearInterval(heartbeat);
      void unsubscribe();
    });

    try {
      const missed = await withTenant(deps.visitorDb, claims.t, (tx) =>
        messagesSince(tx, {
          tenantId: claims.t,
          conversationId,
          afterSeq: lastEventId,
          visitorId: claims.v,
        }),
      );
      for (const m of missed) send({ type: 'message', message: toMessage(m) });
    } catch (err) {
      if (!(err instanceof NotFoundError)) req.log.error({ err }, 'sse replay failed');
      clearInterval(heartbeat);
      await unsubscribe();
      raw.end();
      return;
    }
    replaying = false;
    const order = (e: StreamEvent) =>
      e.type === 'message' ? e.message.seq : Number.MAX_SAFE_INTEGER;
    for (const b of buffered.sort((a, z2) => order(a) - order(z2))) send(b);
  });

  // ---- Dashboard: WebSocket --------------------------------------------------------
  app.get('/ws', { websocket: true }, async (socket, req) => {
    const result = await authenticate(deps.identityDb, req.cookies[SESSION_COOKIE]);
    if (!result.ok) {
      socket.close(4401, 'unauthorized');
      return;
    }
    // Two-step owed (FEAT-006 §5.3), no workspace, or a suspended tenant (FEAT-070 §5.5).
    const refusal = wsRefusal(result.auth);
    const { tenantId } = result.auth;
    if (refusal || !tenantId) {
      socket.close(refusal?.code ?? 4403, refusal?.reason ?? 'no_workspace');
      return;
    }
    const unsubscribe = await subscriber.subscribe(channels.inbox(tenantId), (e) => {
      // An operator suspended the tenant: close with 4403 so the dashboard refetches /me.
      const close = closeForInboxEvent(e);
      if (close) {
        if (socket.readyState === socket.OPEN) socket.close(close.code, close.reason);
        return;
      }
      const parsedEvent = RealtimeEvent.safeParse(e);
      if (parsedEvent.success && socket.readyState === socket.OPEN)
        socket.send(JSON.stringify(parsedEvent.data));
    });
    const endSession = (e: unknown) => {
      if (SessionEndedEvent.safeParse(e).success && socket.readyState === socket.OPEN)
        socket.close(4401, 'session_ended');
    };
    // A role change or deactivation ends this member's sessions here (FEAT-007 D5); signing
    // this session out, from any device, ends it too (FEAT-008 §5.3).
    // The same channel carries events for this member only (FEAT-043 §5.4): a hand-over
    // request, or an owner or admin taking their conversation.
    const unsubscribeMember = await subscriber.subscribe(
      channels.member(tenantId, result.auth.userId),
      (e) => {
        const memberEvent = MemberEvent.safeParse(e);
        if (memberEvent.success) {
          if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(memberEvent.data));
          return;
        }
        endSession(e);
      },
    );
    const unsubscribeSession = await subscriber.subscribe(
      channels.session(result.auth.sessionId),
      endSession,
    );
    socket.send(JSON.stringify({ type: 'ready' }));
    socket.on('close', () => {
      void unsubscribe();
      void unsubscribeMember();
      void unsubscribeSession();
    });
  });

  return app;
}
