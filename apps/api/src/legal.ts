import {
  LegalDocumentParams,
  LegalDocumentQuery,
  LegalDocumentView,
  TermsAcceptBody,
  TermsStatus,
} from '@kaki/contracts';
import { withTenant } from '@kaki/db';
import {
  acceptTerms,
  effectiveOn,
  legalVersions,
  TermsChangedError,
  termsStatus,
  type LegalVersion,
} from '@kaki/governance';
import { can } from '@kaki/identity';
import type { FastifyRequest } from 'fastify';
import type { TenantSession } from './auth.js';
import { ForbiddenError } from './facts.js';
import type { App, Deps } from './server.js';

const notFound = { error: 'not_found', message: 'Not found' } as const;

/**
 * Legal documents for tenants (AUTH-08, GOV-07; FEAT-073 §3, §5.3): the public text of a
 * version, the tenant's terms state and the Owner's re-acceptance.
 */
export function registerLegalRoutes(
  app: App,
  deps: Deps,
  sessionFrom: (req: FastifyRequest) => Promise<TenantSession>,
) {
  const { dashboardDb, visitorDb } = deps;
  const clock = deps.now ?? (() => new Date());

  // Public (no session): the version in effect, or any published version still standing.
  app.get('/api/v1/legal/:document', async (req, reply) => {
    const params = LegalDocumentParams.safeParse(req.params);
    const query = LegalDocumentQuery.safeParse(req.query);
    if (!params.success || !query.success) return reply.code(404).send(notFound);
    const { document } = params.data;
    const now = clock();
    const { current, scheduled, history } = await visitorDb.db.transaction(
      async (tx) => (await legalVersions(tx, now))[document],
    );
    let shown: LegalVersion | undefined = current;
    if (query.data.version)
      shown = history.find((v) => v.version === query.data.version && !v.withdrawnAt);
    if (!shown) return reply.code(404).send(notFound);
    return LegalDocumentView.parse({
      document,
      title: shown.title,
      version: shown.version,
      effectiveOn: effectiveOn(shown),
      summary: shown.summary,
      body: shown.body,
      upcoming:
        scheduled && scheduled.id !== shown.id
          ? { version: scheduled.version, effectiveOn: effectiveOn(scheduled) }
          : null,
    });
  });

  // Any member: the business's terms state (banner, gate, Privacy and data).
  app.get('/api/v1/terms', async (req) => {
    const s = await sessionFrom(req);
    return withTenant(dashboardDb, s.tenantId, async (tx) =>
      TermsStatus.parse(await termsStatus(tx, s.tenantId, clock(), can(s.role, 'terms.accept'))),
    );
  });

  // The Owner accepts the versions waiting (D4; no re-auth, D11).
  app.post('/api/v1/terms/accept', async (req, reply) => {
    const s = await sessionFrom(req);
    if (!can(s.role, 'terms.accept')) throw new ForbiddenError('terms.accept');
    const { versions } = TermsAcceptBody.parse(req.body);
    const now = clock();
    try {
      return await withTenant(dashboardDb, s.tenantId, async (tx) => {
        await acceptTerms(tx, { tenantId: s.tenantId, userId: s.userId, versions, now });
        return TermsStatus.parse(await termsStatus(tx, s.tenantId, now, true));
      });
    } catch (err) {
      if (err instanceof TermsChangedError)
        return reply.code(409).send({
          error: 'terms_changed',
          message: 'The documents to accept have changed. Review them again.',
        });
      throw err;
    }
  });
}
