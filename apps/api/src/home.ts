import { homeMetrics } from '@kaki/analytics';
import { HomeView } from '@kaki/contracts';
import { withTenant } from '@kaki/db';
import { can, canApprove } from '@kaki/identity';
import { dashboardKb, reviewSummary } from '@kaki/kb';
import type { SessionFrom } from './auth.js';
import { ForbiddenError } from './facts.js';
import type { App, Deps } from './server.js';

/**
 * Home dashboard (SCR-APP-013; DSH-01, UC-37 step 1; FEAT-065 §5.2). Any member reads it;
 * Agents get their own stats (D3). KB health comes from kb `reviewSummary`, the function
 * behind `/kb/review/summary`, so Home and the Review badges show one number (AC-5).
 * Aggregates only: no audit entry.
 */
export function registerHomeRoutes(app: App, deps: Deps, sessionFrom: SessionFrom) {
  const { dashboardDb } = deps;

  app.get('/api/v1/home', async (req, reply) => {
    const s = await sessionFrom(req);
    if (!can(s.role, 'inbox.read')) throw new ForbiddenError('inbox.read');
    const view = await withTenant(dashboardDb, s.tenantId, async (tx) => {
      const metrics = await homeMetrics(tx, {
        tenantId: s.tenantId,
        userId: s.userId,
        scope: s.role === 'agent' ? 'own' : 'business',
        canApprove: canApprove(s),
        now: new Date(),
      });
      let kbHealth: HomeView['kbHealth'] = null;
      if (can(s.role, 'kb.manage')) {
        const r = await reviewSummary(dashboardKb(tx, s.tenantId, s.userId));
        kbHealth = {
          needsReview: r.needsReview,
          conflicts: r.conflicts,
          overdueFacts: r.overdueFacts,
          openCorrections: r.openCorrections,
        };
      }
      return HomeView.parse({ ...metrics, kbHealth });
    });
    return reply.header('Cache-Control', 'no-store').send(view);
  });
}
