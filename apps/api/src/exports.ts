import {
  EXPORT_URL_SECONDS,
  ExportDownload,
  ExportEmptyBody,
  ExportOverview,
  TenantExport,
  type ExportErrorCode,
} from '@kaki/contracts';
import { withTenant, type Tx } from '@kaki/db';
import {
  downloadExport,
  ExportError,
  exportOverview,
  requestExport,
  toTenantExport,
  type ExportRecord,
} from '@kaki/governance';
import { can, memberNames, requireReauth } from '@kaki/identity';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TenantDeletingError, type SessionFrom, type TenantSession } from './auth.js';
import { s3DownloadSigner } from './email-channel.js';
import { ForbiddenError } from './facts.js';
import type { App, Deps, DownloadSigner } from './server.js';

const STATUS: Record<ExportErrorCode, number> = {
  export_running: 409,
  too_many_exports: 429,
  not_ready: 409,
  expired: 410,
  not_found: 404,
};
const MESSAGE: Record<ExportErrorCode, string> = {
  export_running: 'An export is already being prepared',
  too_many_exports: 'You can request 3 exports in 24 hours',
  not_ready: 'This export is not ready to download',
  expired: 'This export has expired; request a new one',
  not_found: 'No such export',
};

/** `ExportError` → its status and `{ error, message[, nextRequestAt] }` (FEAT-062 §3). */
export function exportErrorReply(err: unknown): {
  status: number;
  body: { error: ExportErrorCode; message: string; nextRequestAt?: string };
} | null {
  if (!(err instanceof ExportError)) return null;
  return {
    status: STATUS[err.code],
    body: {
      error: err.code,
      message: MESSAGE[err.code],
      ...(err.nextRequestAt ? { nextRequestAt: err.nextRequestAt } : {}),
    },
  };
}

const ExportId = z.uuid();

/** The exports bucket's signer: the test's, else from config (§5.5). */
function signerOf(deps: Deps): DownloadSigner {
  if (deps.exportDownloads) return deps.exportDownloads;
  return s3DownloadSigner({
    bucket: deps.config.EXPORTS_BUCKET,
    region: deps.config.AWS_REGION,
    endpoint: deps.config.AWS_ENDPOINT_URL,
  });
}

/**
 * Tenant data export (SCR-APP-051; GOV-12, UC-24; FEAT-062 §3, §5.5): the page's state, a
 * request (re-auth, D7) and a 5-minute signed download (re-auth, D5). Owner and Admin
 * (`settings.manage`); tenant from the session only, another tenant's ID is 404.
 */
export function registerExportRoutes(app: App, deps: Deps, sessionFrom: SessionFrom) {
  const { dashboardDb, identityDb } = deps;
  const now = () => new Date();
  let signer: DownloadSigner | null = null;

  async function manager(req: FastifyRequest) {
    // FEAT-010 D9: while the business is scheduled for deletion, the Owner can still export.
    const s = await sessionFrom(req, { allowDeleting: true });
    if (s.deleting && s.role !== 'owner') throw new TenantDeletingError();
    if (!can(s.role, 'settings.manage')) throw new ForbiddenError('settings.manage');
    return s;
  }
  const inTenant = <T>(s: TenantSession, fn: (tx: Tx) => Promise<T>) =>
    withTenant(dashboardDb, s.tenantId, fn);

  async function shape(s: TenantSession, r: ExportRecord, at: Date): Promise<TenantExport> {
    const names = await withTenant(identityDb, s.tenantId, (tx) =>
      memberNames(tx, [r.requestedBy]),
    );
    return TenantExport.parse(toTenantExport(r, names.get(r.requestedBy) ?? null, at));
  }

  app.get('/api/v1/exports', async (req) => {
    const s = await manager(req);
    const at = now();
    const o = await inTenant(s, (tx) => exportOverview(tx, at));
    return ExportOverview.parse({
      latest: o.latest ? await shape(s, o.latest, at) : null,
      requestsLeft: o.requestsLeft,
      nextRequestAt: o.nextRequestAt,
    });
  });

  app.post('/api/v1/exports', async (req, reply) => {
    const s = await manager(req);
    ExportEmptyBody.parse(req.body ?? {});
    requireReauth(s);
    const at = now();
    const rec = await inTenant(s, (tx) => requestExport(tx, s.tenantId, s.userId, at));
    return reply.code(202).send(await shape(s, rec, at));
  });

  app.post('/api/v1/exports/:id/download', async (req) => {
    const s = await manager(req);
    ExportEmptyBody.parse(req.body ?? {});
    const id = ExportId.safeParse((req.params as { id: string }).id);
    if (!id.success) throw new ExportError('not_found');
    requireReauth(s);
    const out = await inTenant(s, (tx) => downloadExport(tx, s.tenantId, s.userId, id.data, now()));
    signer ??= signerOf(deps);
    const url = await signer.sign(out.key, out.fileName, EXPORT_URL_SECONDS);
    return ExportDownload.parse({ url, fileName: out.fileName });
  });
}
