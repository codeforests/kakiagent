import {
  OpsLegalOverview,
  OpsLegalPublish,
  OpsLegalVersion,
  OpsLegalVersionParams,
} from '@kaki/contracts';
import {
  LegalPublishError,
  opsLegalOverview,
  opsLegalVersion,
  publishLegalVersion,
  versionCode,
  withdrawLegalVersion,
  type LegalVersion,
} from '@kaki/governance';
import { operatorAudit, type OperatorAuth } from '@kaki/identity/operators';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Deps } from './server.js';

export interface LegalOpsHelpers {
  opFrom: (req: FastifyRequest) => Promise<OperatorAuth>;
  requireStepUp: (op: OperatorAuth) => void;
  ipOf: (req: FastifyRequest) => string;
}

/**
 * Legal document versions in the console (GOV-07, AUTH-08, UC-34; FEAT-073 §3, §5.3), inside
 * the `/ops/v1` scope of `operator.ts`, which maps `LegalPublishError` through `OPS_ERRORS`.
 * Publishing and withdrawing need step-up (D6) and are audited in the same transaction.
 */
export function registerLegalOpsRoutes(
  ops: FastifyInstance,
  deps: Deps,
  { opFrom, requireStepUp, ipOf }: LegalOpsHelpers,
) {
  const { operatorDb, config } = deps;
  const clock = deps.now ?? (() => new Date());
  const supportEmail = config.SUPPORT_EMAIL ?? null;

  const detailOf = (v: LegalVersion, notices: number) => ({
    versionId: v.id,
    document: v.document,
    version: versionCode(v.version),
    material: v.material,
    notices,
  });
  const view = async (id: string, now: Date) => {
    const v = await operatorDb.db.transaction((tx) => opsLegalVersion(tx, id, now));
    if (!v) throw new LegalPublishError('not_found');
    return OpsLegalVersion.parse(v);
  };

  ops.get('/legal', async (req) => {
    await opFrom(req);
    const now = clock();
    return OpsLegalOverview.parse(
      await operatorDb.db.transaction((tx) => opsLegalOverview(tx, now)),
    );
  });

  ops.get('/legal/versions/:id', async (req) => {
    await opFrom(req);
    const { id } = OpsLegalVersionParams.parse(req.params);
    return view(id, clock());
  });

  ops.post('/legal/versions', async (req, reply) => {
    const op = await opFrom(req);
    requireStepUp(op);
    const body = OpsLegalPublish.parse(req.body);
    const now = clock();
    const { version } = await operatorDb.db.transaction(async (tx) => {
      const out = await publishLegalVersion(tx, body, {
        operatorId: op.operatorId,
        now,
        supportEmail,
        appUrl: config.PUBLIC_APP_URL,
      });
      await operatorAudit(tx, {
        actor: 'operator',
        operatorId: op.operatorId,
        action: 'legal.published',
        detail: detailOf(out.version, out.notices),
        ip: ipOf(req),
      });
      return out;
    });
    return reply.code(201).send(await view(version.id, now));
  });

  ops.post('/legal/versions/:id/withdraw', async (req) => {
    const op = await opFrom(req);
    requireStepUp(op);
    const { id } = OpsLegalVersionParams.parse(req.params);
    const now = clock();
    await operatorDb.db.transaction(async (tx) => {
      const out = await withdrawLegalVersion(tx, id, { operatorId: op.operatorId, now });
      await operatorAudit(tx, {
        actor: 'operator',
        operatorId: op.operatorId,
        action: 'legal.withdrawn',
        detail: detailOf(out.version, out.notices),
        ip: ipOf(req),
      });
    });
    return view(id, now);
  });
}
