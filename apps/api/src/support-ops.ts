import {
  FactList,
  MAX_FILE_BYTES,
  SourceList,
  SupportConversation,
  SupportConversationPage,
  SupportConversationParams,
  SupportConversationQuery,
  SupportFactQuery,
  SupportSession,
  ThreadPage,
  ThreadPageQuery,
  type SupportArea,
} from '@kaki/contracts';
import { sql, withSupport, withTenant, type Tx, type ZoneDb } from '@kaki/db';
import type { OperatorAuth } from '@kaki/identity/operators';
import {
  auditSupportRead,
  endSupportSession,
  startSupportSession,
  supportSessionState,
  touchSupportSession,
  type OpenSupportSession,
  type SupportViewKind,
} from '@kaki/identity/support';
import {
  BadCursorError,
  conversationSummary,
  getConversation,
  getThread,
  listConversations,
} from '@kaki/inbox';
import { listFacts, listSources, sourceFactCounts, supportKb } from '@kaki/kb';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { effectivePlan } from '@kaki/tenancy/limits';
import { toFact } from './facts.js';
import { OpsHttpError } from './ops-errors.js';
import type { Deps } from './server.js';
import { toSource } from './sources.js';

const THREAD_PAGE = 100;
const PAGE = 25;
const TenantParams = z.strictObject({ id: z.uuid() });
/** Team members stay unnamed in support reads (D5): owners show as "A team member". */
const NO_NAMES = async () => new Map<string, string>();

export interface SupportOpsHelpers {
  opFrom: (req: FastifyRequest) => Promise<OperatorAuth>;
  requireStepUp: (op: OperatorAuth) => void;
  ipOf: (req: FastifyRequest) => string;
}

/** The tenant's name for the session banner (the zone reads names only through a function). */
async function tenantName(opDb: ZoneDb, tenantId: string): Promise<string> {
  const { rows } = await opDb.db.execute<{ name: string }>(
    sql`select name from ops_tenant_names(${`{${tenantId}}`}::uuid[])`,
  );
  return rows[0]?.name ?? tenantId;
}

interface StateRow extends Record<string, unknown> {
  grant_id: string;
  areas: SupportArea[];
  granted_at: Date;
  expires_at: Date;
  granted_by_name: string | null;
  operator_id: string | null;
  operator_name: string | null;
  my_session_id: string | null;
  my_session_started_at: Date | null;
}

/** `OpsTenantDetail.support` (§3) from `ops_support_state()`. */
export async function supportStateOf(opDb: ZoneDb, tenantId: string, operatorId: string) {
  const { rows } = await opDb.db.execute<StateRow>(
    sql`select * from ops_support_state(${tenantId}::uuid, ${operatorId}::uuid)`,
  );
  const r = rows[0];
  if (!r) return { grant: null, mySession: null };
  return {
    grant: {
      id: r.grant_id,
      areas: r.areas,
      grantedAt: new Date(r.granted_at).toISOString(),
      expiresAt: new Date(r.expires_at).toISOString(),
      grantedByName: r.granted_by_name,
      operator:
        r.operator_id && r.operator_name ? { id: r.operator_id, name: r.operator_name } : null,
    },
    mySession:
      r.my_session_id && r.my_session_started_at
        ? { id: r.my_session_id, startedAt: new Date(r.my_session_started_at).toISOString() }
        : null,
  };
}

/**
 * Support access, operator side (DSH-06, UC-33 2–4; FEAT-063 §3, §5.3, §5.5), in the
 * operator scope (`/ops/v1`, its error handler and Origin check). Session routes, then the
 * read-only `support/*` reads: each checks the session first (403 `support_ended`), then the
 * area (403 `area_not_granted`), then reads inside `withSupport`, where the restrictive
 * `support_read` policies are the backstop, and audits the read in both logs in the same
 * transaction. No write route exists here.
 */
export function registerSupportOpsRoutes(ops: FastifyInstance, deps: Deps, h: SupportOpsHelpers) {
  const { operatorDb, config } = deps;
  const actorOf = (op: OperatorAuth, req: FastifyRequest) => ({
    operatorId: op.operatorId,
    operatorName: op.name,
    operatorSessionId: op.sessionId,
    ip: h.ipOf(req),
  });

  async function shape(tenantId: string, s: OpenSupportSession): Promise<SupportSession> {
    const [name, grantedByName] = await Promise.all([
      tenantName(operatorDb, tenantId),
      grantorName(tenantId),
    ]);
    return SupportSession.parse({
      id: s.id,
      tenant: { id: tenantId, name },
      areas: s.areas,
      expiresAt: s.expiresAt.toISOString(),
      grantedByName,
      startedAt: s.startedAt.toISOString(),
    });
  }
  async function grantorName(tenantId: string): Promise<string | null> {
    const { rows } = await operatorDb.db.execute<{ granted_by_name: string | null }>(
      sql`select granted_by_name from ops_support_state(${tenantId}::uuid, null)`,
    );
    return rows[0]?.granted_by_name ?? null;
  }

  /**
   * The open session or 403 `support_ended { reason }` (ending a stale one, audited once).
   * A suspended tenant answers 409 `tenant_suspended` even to an open session (D4: the Owner
   * can't revoke while suspended), so no support read runs on it.
   */
  async function openSession(op: OperatorAuth, req: FastifyRequest, tenantId: string) {
    const state = await withTenant(operatorDb, tenantId, async (tx) => {
      const { rows } = await tx.execute<{ status: string }>(
        sql`select status from tenants where id = ${tenantId}`,
      );
      if (rows[0]?.status === 'suspended') return 'suspended' as const;
      return supportSessionState(tx, tenantId, actorOf(op, req));
    });
    if (state === 'suspended') throw new OpsHttpError(409, 'tenant_suspended');
    if (!state.open) throw new OpsHttpError(403, 'support_ended', { reason: state.reason });
    return state.session;
  }

  /**
   * One support read: session, area, touch, then the read and its audit entries in one
   * `withSupport` transaction.
   */
  async function read<T>(
    req: FastifyRequest,
    area: SupportArea,
    view: SupportViewKind,
    fn: (tx: Tx, tenantId: string, op: OperatorAuth) => Promise<T>,
    conversationId?: string,
  ): Promise<T> {
    const op = await h.opFrom(req);
    const { id: tenantId } = TenantParams.parse({ id: (req.params as { id?: string }).id });
    const session = await openSession(op, req, tenantId);
    if (!session.areas.includes(area)) throw new OpsHttpError(403, 'area_not_granted');
    await withTenant(operatorDb, tenantId, (tx) => touchSupportSession(tx, session.id));
    return withSupport(
      operatorDb,
      tenantId,
      { operatorId: op.operatorId, supportSessionId: session.id },
      async (tx) => {
        const out = await fn(tx, tenantId, op);
        await auditSupportRead(
          tx,
          tenantId,
          { operatorId: op.operatorId, ip: h.ipOf(req) },
          { sessionId: session.id, area, view, conversationId },
        );
        return out;
      },
    );
  }

  // ---- Sessions ------------------------------------------------------------------------
  ops.post('/tenants/:id/support/sessions', async (req, reply) => {
    const op = await h.opFrom(req);
    const { id: tenantId } = TenantParams.parse(req.params);
    h.requireStepUp(op);
    const { session, created } = await withTenant(operatorDb, tenantId, (tx) =>
      startSupportSession(tx, tenantId, actorOf(op, req)),
    );
    return reply.code(created ? 201 : 200).send(await shape(tenantId, session));
  });

  ops.get('/tenants/:id/support/session', async (req) => {
    const op = await h.opFrom(req);
    const { id: tenantId } = TenantParams.parse(req.params);
    return shape(tenantId, await openSession(op, req, tenantId));
  });

  ops.post('/tenants/:id/support/end', async (req, reply) => {
    const op = await h.opFrom(req);
    const { id: tenantId } = TenantParams.parse(req.params);
    await withTenant(operatorDb, tenantId, (tx) =>
      endSupportSession(tx, tenantId, { operatorId: op.operatorId, ip: h.ipOf(req) }),
    );
    return reply.code(204).send();
  });

  // ---- Reads (D5) ----------------------------------------------------------------------
  ops.get('/tenants/:id/support/conversations', async (req) => {
    const q = SupportConversationQuery.parse(req.query);
    try {
      const page = await read(req, 'conversations', 'conversations', (tx, t) =>
        listConversations(tx, t, { ...q, limit: Math.min(q.limit, PAGE) }, NO_NAMES),
      );
      return SupportConversationPage.parse(page);
    } catch (err) {
      if (err instanceof BadCursorError) throw new OpsHttpError(400, 'bad_request');
      throw err;
    }
  });

  ops.get('/tenants/:id/support/conversations/:cid', async (req) => {
    const { cid } = SupportConversationParams.parse(req.params);
    const out = await read(
      req,
      'conversations',
      'conversation',
      async (tx, t) => {
        if (!(await getConversation(tx, t, cid))) return null;
        return {
          summary: (await conversationSummary(tx, t, cid, NO_NAMES))!,
          thread: await getThread(tx, t, cid, { limit: THREAD_PAGE }),
        };
      },
      cid,
    );
    if (!out) throw new OpsHttpError(404, 'not_found');
    return SupportConversation.parse(out);
  });

  ops.get('/tenants/:id/support/conversations/:cid/messages', async (req) => {
    const { cid } = SupportConversationParams.parse(req.params);
    const { before } = ThreadPageQuery.parse(req.query);
    const page = await read(
      req,
      'conversations',
      'messages',
      async (tx, t) =>
        (await getConversation(tx, t, cid))
          ? getThread(tx, t, cid, { before, limit: THREAD_PAGE })
          : null,
      cid,
    );
    if (!page) throw new OpsHttpError(404, 'not_found');
    return ThreadPage.parse(page);
  });

  ops.get('/tenants/:id/support/facts', async (req) => {
    const q = SupportFactQuery.parse(req.query);
    const page = await read(req, 'knowledge', 'facts', (tx, t, op) =>
      listFacts(supportKb(tx, t, op.operatorId), q),
    );
    return FactList.parse({ facts: page.facts.map(toFact), nextCursor: page.nextCursor });
  });

  ops.get('/tenants/:id/support/sources', async (req) => {
    const body = await read(req, 'knowledge', 'sources', async (tx, t, op) => {
      const ctx = supportKb(tx, t, op.operatorId);
      const [rows, counts] = await Promise.all([listSources(ctx), sourceFactCounts(ctx)]);
      const { limits } = await effectivePlan(tx, t);
      return { sources: rows.map((r) => toSource(r, counts.get(r.id))), fileLimit: limits.files };
    });
    return SourceList.parse({
      ...body,
      pageLimit: config.CRAWL_PAGE_LIMIT,
      maxFileBytes: MAX_FILE_BYTES,
    });
  });
}
