import {
  DowngradeApplyBody,
  DowngradePreview,
  DowngradeSelectionBody,
  PlanView,
  ResumeBody,
} from '@kaki/contracts';
import { withTenant, type Tx } from '@kaki/db';
import { can, memberNames } from '@kaki/identity';
import { applyNow, planView, previewDowngrade, resume, saveSelection } from '@kaki/tenancy';
import type { FastifyRequest } from 'fastify';
import type { SessionFrom, TenantSession } from './auth.js';
import { ForbiddenError } from './facts.js';
import type { App, Deps } from './server.js';

/**
 * Plan and usage (SCR-APP-046; DSH-04, DSH-07, DSH-08, UC-34 3a; FEAT-067 §3, §5.4): Owner
 * and Admin read (`settings.manage`); only the Owner chooses what a downgrade keeps, applies
 * it and resumes paused items (`plan.choose`, D7). No re-auth: nothing is deleted (D7).
 * Errors map in `app.ts` (`plan_limit`, `over_limit`, `state_changed`, ...).
 */
export function registerPlanRoutes(app: App, deps: Deps, sessionFrom: SessionFrom) {
  const { dashboardDb, identityDb, config } = deps;

  async function viewer(req: FastifyRequest) {
    const s = await sessionFrom(req);
    if (!can(s.role, 'settings.manage')) throw new ForbiddenError('settings.manage');
    return s;
  }
  async function chooser(req: FastifyRequest) {
    const s = await viewer(req);
    if (!can(s.role, 'plan.choose')) throw new ForbiddenError('plan.choose');
    return s;
  }
  const inTenant = <T>(s: TenantSession, fn: (tx: Tx) => Promise<T>) =>
    withTenant(dashboardDb, s.tenantId, fn);
  const viewOf = (s: TenantSession, tx: Tx) =>
    planView(tx, s.tenantId, {
      canChoose: can(s.role, 'plan.choose'),
      contact: config.SUPPORT_EMAIL ?? null,
      names: (ids) => withTenant(identityDb, s.tenantId, (itx) => memberNames(itx, ids)),
    });
  const owner = (s: TenantSession) => ({ tenantId: s.tenantId, userId: s.userId });

  app.get('/api/v1/plan', async (req) => {
    const s = await viewer(req);
    return PlanView.parse(await inTenant(s, (tx) => viewOf(s, tx)));
  });

  app.get('/api/v1/plan/downgrade', async (req) => {
    const s = await viewer(req);
    return DowngradePreview.parse(await inTenant(s, (tx) => previewDowngrade(tx, s.tenantId)));
  });

  app.put('/api/v1/plan/downgrade', async (req) => {
    const s = await chooser(req);
    const body = DowngradeSelectionBody.parse(req.body);
    return DowngradePreview.parse(await inTenant(s, (tx) => saveSelection(tx, owner(s), body)));
  });

  app.post('/api/v1/plan/downgrade/apply', async (req) => {
    const s = await chooser(req);
    const { version } = DowngradeApplyBody.parse(req.body);
    const view = await inTenant(s, async (tx) => {
      await applyNow(tx, owner(s), version);
      return viewOf(s, tx);
    });
    return PlanView.parse(view);
  });

  app.post('/api/v1/plan/resume', async (req) => {
    const s = await chooser(req);
    const body = ResumeBody.parse(req.body);
    const view = await inTenant(s, async (tx) => {
      await resume(tx, owner(s), body.kind, body.id);
      return viewOf(s, tx);
    });
    return PlanView.parse(view);
  });
}
