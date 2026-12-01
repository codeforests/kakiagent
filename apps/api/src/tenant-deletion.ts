import {
  RestoreDeletionResponse,
  ScheduleDeletionBody,
  type TenantDeletingEvent,
} from '@kaki/contracts';
import { telegramApi } from '@kaki/channels';
import { withTenant, type Tx } from '@kaki/db';
import { can, requireReauth } from '@kaki/identity';
import { channels } from '@kaki/platform';
import { deletionOf, restoreDeletion, scheduleDeletion } from '@kaki/tenancy/deletion';
import type { FastifyRequest } from 'fastify';
import type { SessionFrom, TenantSession } from './auth.js';
import { emailDepsFrom } from './email-channel.js';
import { ForbiddenError } from './facts.js';
import { deletionView } from './ownership.js';
import type { App, Deps } from './server.js';
import { channelSealerOf, telegramApiOf } from './telegram-channel.js';

/**
 * Tenant deletion (SCR-APP-053, SCR-APP-059; AUTH-07, UC-08, AUTH-03; FEAT-010 §3, §5.2,
 * §5.4): the Owner schedules (typed name, re-auth) and restores (re-auth); every member reads
 * the schedule for the closed page. These routes stay open while deleting (`allowDeleting`).
 */
export function registerTenantDeletionRoutes(app: App, deps: Deps, sessionFrom: SessionFrom) {
  const { dashboardDb, publisher } = deps;
  const open = (req: FastifyRequest) => sessionFrom(req, { allowDeleting: true });

  async function ownerOf(req: FastifyRequest) {
    const s = await open(req);
    if (!can(s.role, 'tenant.ownership')) throw new ForbiddenError('tenant.ownership');
    return s;
  }
  const inTenant = <T>(s: TenantSession, fn: (tx: Tx) => Promise<T>) =>
    withTenant(dashboardDb, s.tenantId, fn);

  app.get('/api/v1/tenant/deletion', async (req) => {
    const s = await open(req);
    return deletionView(deps, s.tenantId, await inTenant(s, (tx) => deletionOf(tx, s.tenantId)));
  });

  app.post('/api/v1/tenant/deletion', async (req, reply) => {
    const s = await ownerOf(req);
    const body = ScheduleDeletionBody.parse(req.body);
    // AUTH-03: deleting the business is a sensitive action.
    requireReauth(s);
    const { deletion, closed } = await inTenant(s, (tx) =>
      scheduleDeletion(tx, {
        tenantId: s.tenantId,
        ownerId: s.userId,
        confirmName: body.confirmName,
        sealer: channelSealerOf(deps),
      }),
    );
    // After the commit, best effort (D6): unhook the bot and delete the sending identity, so
    // nothing reaches or leaves the business while it waits. Failures are logged, not retried:
    // inbound for a deleting tenant isn't stored anyway (D7).
    if (closed.telegramToken) {
      await telegramApi(closed.telegramToken, telegramApiOf(deps))
        .deleteWebhook()
        .catch((err: unknown) => req.log.warn({ err }, 'telegram deleteWebhook failed'));
    }
    if (closed.emailDomain) {
      const domain = closed.emailDomain;
      await emailDepsFrom(deps)
        .identities.remove(domain)
        .catch((err: unknown) => req.log.warn({ err }, 'sending identity removal failed'));
    }
    // Realtime closes every socket of the tenant with 4403 `tenant_deleting` (§3).
    const event: TenantDeletingEvent = { type: 'tenant_deleting' };
    await publisher
      .publish(channels.inbox(s.tenantId), event)
      .catch((err: unknown) => req.log.warn({ err }, 'tenant_deleting publish failed'));
    return reply.code(201).send(await deletionView(deps, s.tenantId, deletion));
  });

  app.post('/api/v1/tenant/deletion/restore', async (req) => {
    const s = await ownerOf(req);
    requireReauth(s);
    const r = await inTenant(s, (tx) =>
      restoreDeletion(tx, { tenantId: s.tenantId, ownerId: s.userId }),
    );
    return RestoreDeletionResponse.parse({ restored: true, ...r });
  });
}
