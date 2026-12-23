import {
  insightsCsv,
  insightsCsvFileName,
  insightsMetrics,
  InvalidRange,
  rangeOf,
  type InsightsRange,
} from '@kaki/analytics';
import { AnalyticsQuery, AnalyticsView } from '@kaki/contracts';
import { withTenant, type Tx } from '@kaki/db';
import { audit, auditCode } from '@kaki/governance';
import { can, canApprove } from '@kaki/identity';
import { gapQuestions } from '@kaki/inbox';
import { factChips } from '@kaki/kb';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SessionFrom, TenantSession } from './auth.js';
import { ForbiddenError } from './facts.js';
import type { App, Deps } from './server.js';

/** Shown for a fact deleted since the AI answered with it (AC-3). */
export const REMOVED_FACT_LABEL = 'Removed fact';

/**
 * Insights (SCR-APP-034; DSH-02, APR-05, UC-37 step 2; FEAT-066 §5.5). Any member reads it;
 * Agents get their own stats (D3). Analytics returns fact and gap-item ids; labels come from kb
 * (`factChips`, i.e. `factLabel`) and inbox (`gapQuestions`, newest ask) here, so analytics
 * stays below both. The CSV is aggregate-only (D8) and audited as `analytics.exported`.
 */
export function registerInsightRoutes(app: App, deps: Deps, sessionFrom: SessionFrom) {
  const { dashboardDb } = deps;

  async function sessionAndRange(req: FastifyRequest, reply: FastifyReply) {
    const s = await sessionFrom(req);
    if (!can(s.role, 'inbox.read')) throw new ForbiddenError('inbox.read');
    const q = AnalyticsQuery.safeParse(req.query);
    try {
      if (!q.success) throw new InvalidRange('Bad dates');
      return { s, range: rangeOf(q.data, new Date()) };
    } catch (err) {
      if (!(err instanceof InvalidRange)) throw err;
      void reply.code(400).send({
        error: 'invalid_range',
        message: 'Choose a range of up to 366 days that ends today or earlier.',
      });
      return null;
    }
  }

  app.get('/api/v1/analytics', async (req, reply) => {
    const ok = await sessionAndRange(req, reply);
    if (!ok) return reply;
    const view = await withTenant(dashboardDb, ok.s.tenantId, (tx) => viewOf(tx, ok.s, ok.range));
    return reply.header('Cache-Control', 'no-store').send(view);
  });

  app.get('/api/v1/analytics/export', async (req, reply) => {
    const ok = await sessionAndRange(req, reply);
    if (!ok) return reply;
    const { s, range } = ok;
    const csv = await withTenant(dashboardDb, s.tenantId, async (tx) => {
      const view = await viewOf(tx, s, range);
      await audit.append(tx, s.tenantId, {
        action: 'analytics.exported',
        actorType: 'user',
        actorId: s.userId,
        subjectType: 'tenant',
        subjectId: s.tenantId,
        payload: {
          from: auditCode(range.from),
          to: auditCode(range.to),
          scope: auditCode(view.scope),
        },
      });
      return insightsCsv(view);
    });
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${insightsCsvFileName(range)}"`)
      .header('Cache-Control', 'no-store')
      .send(csv);
  });
}

async function viewOf(tx: Tx, s: TenantSession, range: InsightsRange): Promise<AnalyticsView> {
  const m = await insightsMetrics(tx, {
    tenantId: s.tenantId,
    userId: s.userId,
    role: s.role,
    canApprove: canApprove(s),
    kbManage: can(s.role, 'kb.manage'),
    range,
    now: new Date(),
  });
  const facts = m.topQuestions?.length
    ? new Map(
        (
          await factChips(
            tx,
            s.tenantId,
            m.topQuestions.map((t) => t.factId),
          )
        ).map((f) => [f.id, f.label]),
      )
    : new Map<string, string>();
  const topicIds = m.unanswered?.topics.map((t) => t.correctionId) ?? [];
  const newest = await gapQuestions(tx, s.tenantId, topicIds, { perItem: 1 });
  return AnalyticsView.parse({
    ...m,
    topQuestions:
      m.topQuestions?.map((t) => ({ ...t, label: facts.get(t.factId) ?? REMOVED_FACT_LABEL })) ??
      null,
    unanswered: m.unanswered && {
      ...m.unanswered,
      topics: m.unanswered.topics.map((t) => ({
        ...t,
        question: newest.get(t.correctionId)?.[0]?.body ?? '',
      })),
    },
  });
}
