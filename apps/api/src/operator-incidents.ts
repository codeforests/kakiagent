import {
  OpsIncident,
  OpsIncidentCreate,
  OpsIncidentList,
  OpsIncidentNoteBody,
  OpsIncidentParams,
  OpsIncidentQuery,
  OpsIncidentStatusBody,
  OpsIncidentTenantBody,
  OpsIncidentTenantParams,
  OpsIncidentTenantsBody,
  OpsIncidentUpdate,
} from '@kaki/contracts';
import type { OperatorAuth } from '@kaki/identity/operators';
import {
  addIncidentTenants,
  assessIncidentTenant,
  getIncident,
  listIncidents,
  noteIncident,
  recordIncident,
  setIncidentStatus,
  updateIncident,
} from '@kaki/tenancy/admin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Deps } from './server.js';

export interface IncidentOpsHelpers {
  opFrom: (req: FastifyRequest) => Promise<OperatorAuth>;
  requireStepUp: (op: OperatorAuth) => void;
  ipOf: (req: FastifyRequest) => string;
}

/**
 * The security incident register (GOV-10, UC-38; FEAT-072 §3), inside the `/ops/v1` scope of
 * `operator.ts`, which maps `IncidentError` codes through `OPS_ERRORS`. Every write is audited
 * in the operator audit; only queuing a tenant notice needs step-up (D4).
 */
export function registerIncidentOpsRoutes(
  ops: FastifyInstance,
  deps: Deps,
  { opFrom, ipOf }: IncidentOpsHelpers,
) {
  const { operatorDb } = deps;
  const actorOf = (op: OperatorAuth, req: FastifyRequest) => ({
    operatorId: op.operatorId,
    ip: ipOf(req),
  });

  ops.get('/incidents', async (req) => {
    await opFrom(req);
    const q = OpsIncidentQuery.parse(req.query);
    return OpsIncidentList.parse(await listIncidents(operatorDb, q, new Date()));
  });

  ops.post('/incidents', async (req, reply) => {
    const op = await opFrom(req);
    const body = OpsIncidentCreate.parse(req.body);
    const incident = await recordIncident(operatorDb, body, actorOf(op, req), new Date());
    return reply.code(201).send(OpsIncident.parse(incident));
  });

  ops.get('/incidents/:id', async (req) => {
    await opFrom(req);
    const { id } = OpsIncidentParams.parse(req.params);
    return OpsIncident.parse(await getIncident(operatorDb.db, id, new Date()));
  });

  ops.patch('/incidents/:id', async (req) => {
    const op = await opFrom(req);
    const { id } = OpsIncidentParams.parse(req.params);
    const body = OpsIncidentUpdate.parse(req.body);
    return OpsIncident.parse(
      await updateIncident(operatorDb, id, body, actorOf(op, req), new Date()),
    );
  });

  ops.post('/incidents/:id/status', async (req) => {
    const op = await opFrom(req);
    const { id } = OpsIncidentParams.parse(req.params);
    const body = OpsIncidentStatusBody.parse(req.body);
    return OpsIncident.parse(
      await setIncidentStatus(operatorDb, id, body, actorOf(op, req), new Date()),
    );
  });

  ops.post('/incidents/:id/tenants', async (req) => {
    const op = await opFrom(req);
    const { id } = OpsIncidentParams.parse(req.params);
    const { tenantIds } = OpsIncidentTenantsBody.parse(req.body);
    return OpsIncident.parse(
      await addIncidentTenants(operatorDb, id, tenantIds, actorOf(op, req), new Date()),
    );
  });

  ops.patch('/incidents/:id/tenants/:tenantId', async (req) => {
    const op = await opFrom(req);
    const { id, tenantId } = OpsIncidentTenantParams.parse(req.params);
    const body = OpsIncidentTenantBody.parse(req.body);
    return OpsIncident.parse(
      await assessIncidentTenant(operatorDb, id, tenantId, body, actorOf(op, req), new Date()),
    );
  });

  ops.post('/incidents/:id/notes', async (req) => {
    const op = await opFrom(req);
    const { id } = OpsIncidentParams.parse(req.params);
    const { note } = OpsIncidentNoteBody.parse(req.body);
    return OpsIncident.parse(
      await noteIncident(operatorDb, id, note, actorOf(op, req), new Date()),
    );
  });
}
