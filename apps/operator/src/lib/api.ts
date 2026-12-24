import {
  OPS_BASE,
  OperatorMe,
  OpsAlert,
  OpsAlertList,
  OpsIncident,
  OpsIncidentList,
  OpsIncidentNoticePreview,
  OpsLegalOverview,
  OpsLegalVersion,
  OpsAuditPage,
  OpsChallengeResult,
  OpsEnrolStart,
  OpsOperatorList,
  OpsRecoveryCodes,
  OpsStepUpResult,
  OpsTenantDetail,
  OpsPlanPreview,
  PlanChangeResult,
  OpsTenantPage,
  OpsVerifyResult,
  FactList,
  SourceList,
  SupportConversation,
  SupportConversationPage,
  SupportSession,
  ThreadPage,
  type ConversationChannel,
  type FactStatus,
  type FactType,
  type InboxView,
  type OpsSecondFactorBody,
  type OpsIncidentCreate,
  type OpsLegalPublish,
  type OpsIncidentFilter,
  type IncidentNoticeKind,
  type OpsIncidentStatusBody,
  type OpsIncidentTenantBody,
  type OpsIncidentUpdate,
  type PlanTier,
  type SuspendReason,
} from '@kaki/contracts';
import type { z } from 'zod';

/**
 * The operator console's client for `/ops/v1` (FEAT-070 §3, §5.6). Same-origin with the
 * `kaki_ops` cookie; every error body becomes an `OpsApiError` carrying its code and, for
 * code checks, `attemptsLeft` or `until`.
 */
export class OpsApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly attemptsLeft: number | null;
  readonly until: string | null;
  /** 403 `support_ended`: why the support session is no longer open (FEAT-063). */
  readonly reason: string | null;
  /** The body's other fields (FEAT-073: `earliest`, `char`). */
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.attemptsLeft = typeof extra.attemptsLeft === 'number' ? extra.attemptsLeft : null;
    this.until = typeof extra.until === 'string' ? extra.until : null;
    this.reason = typeof extra.reason === 'string' ? extra.reason : null;
    this.extra = extra;
  }
}

/** The error's code when it is an `OpsApiError`, else null (network failures, parse errors). */
export const errorCode = (err: unknown) => (err instanceof OpsApiError ? err.code : null);

/** Builds the error from a failed response's status and body (`{ error, message, … }`). */
export function toApiError(status: number, body: unknown, path: string) {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const code = typeof b.error === 'string' ? b.error : status === 401 ? 'unauthenticated' : 'error';
  const message = typeof b.message === 'string' ? b.message : `${path}: ${status}`;
  return new OpsApiError(status, code, message, b);
}

async function send(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
) {
  const url = `${OPS_BASE}${path}`;
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw toApiError(res.status, await res.json().catch(() => ({})), url);
  return res;
}

async function request<S extends z.ZodType>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  schema: S,
  body?: unknown,
): Promise<z.infer<S>> {
  const res = await send(method, path, body);
  return schema.parse(await res.json());
}

/** `?a=1&b=2` from params, leaving out empty values. */
export function queryString(params: Record<string, string | number | boolean | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== '' && v !== false) q.set(k, String(v));
  const qs = q.toString();
  return qs ? `?${qs}` : '';
}

export interface TenantListParams {
  q?: string;
  plan?: string;
  state?: string;
  health?: string;
  overFairUse?: boolean;
  sort?: string;
  page?: number;
}

export interface AuditListParams {
  operator?: string;
  action?: string;
  tenant?: string;
  from?: string;
  to?: string;
  cursor?: number;
}

export interface AlertListParams {
  state?: string;
  kind?: string;
  tenant?: string;
  cursor?: string;
}

export const api = {
  requestLink: async (email: string) => {
    await send('POST', '/auth/link', { email });
  },
  verify: (token: string) => request('POST', '/auth/verify', OpsVerifyResult, { token }),
  me: () => request('GET', '/me', OperatorMe),
  enrolStart: () => request('POST', '/auth/enrol/start', OpsEnrolStart, {}),
  enrolConfirm: (code: string) =>
    request('POST', '/auth/enrol/confirm', OpsRecoveryCodes, { code }),
  challenge: (body: OpsSecondFactorBody) =>
    request('POST', '/auth/challenge', OpsChallengeResult, body),
  stepUp: (body: OpsSecondFactorBody) => request('POST', '/auth/step-up', OpsStepUpResult, body),
  regenerateRecoveryCodes: () => request('POST', '/auth/recovery-codes', OpsRecoveryCodes, {}),
  signOut: async (everywhere = false) => {
    await send('POST', everywhere ? '/auth/sign-out-everywhere' : '/auth/sign-out', {});
  },
  tenants: (params: TenantListParams) =>
    request('GET', `/tenants${queryString({ ...params })}`, OpsTenantPage),
  tenant: (id: string) => request('GET', `/tenants/${encodeURIComponent(id)}`, OpsTenantDetail),
  /** FEAT-067: applied at once, or pending for 7 days when usage is over the new plan. */
  changePlan: (id: string, plan: PlanTier) =>
    request('PUT', `/tenants/${encodeURIComponent(id)}/plan`, PlanChangeResult, { plan }),
  planPreview: (id: string, plan: PlanTier) =>
    request(
      'GET',
      `/tenants/${encodeURIComponent(id)}/plan-preview${queryString({ plan })}`,
      OpsPlanPreview,
    ),
  cancelPendingPlan: (id: string) =>
    request('DELETE', `/tenants/${encodeURIComponent(id)}/plan/pending`, OpsTenantDetail),
  suspend: (id: string, reason: SuspendReason, note?: string) =>
    request('POST', `/tenants/${encodeURIComponent(id)}/suspend`, OpsTenantDetail, {
      reason,
      ...(note ? { note } : {}),
    }),
  unsuspend: (id: string, note?: string) =>
    request('POST', `/tenants/${encodeURIComponent(id)}/unsuspend`, OpsTenantDetail, {
      ...(note ? { note } : {}),
    }),
  audit: (params: AuditListParams) =>
    request('GET', `/audit${queryString({ ...params })}`, OpsAuditPage),
  operators: () => request('GET', '/operators', OpsOperatorList),
  // ---- Alerts (FEAT-071 §3): spend spikes and abuse flags ----
  alerts: (params: AlertListParams) =>
    request('GET', `/alerts${queryString({ ...params })}`, OpsAlertList),
  acknowledgeAlert: (id: string) =>
    request('POST', `/alerts/${encodeURIComponent(id)}/acknowledge`, OpsAlert, {}),
  // ---- Legal documents (FEAT-073 §3): writes need step-up ----
  legal: () => request('GET', '/legal', OpsLegalOverview),
  legalVersion: (id: string) =>
    request('GET', `/legal/versions/${encodeURIComponent(id)}`, OpsLegalVersion),
  publishLegal: (body: OpsLegalPublish) =>
    request('POST', '/legal/versions', OpsLegalVersion, body),
  withdrawLegal: (id: string) =>
    request('POST', `/legal/versions/${encodeURIComponent(id)}/withdraw`, OpsLegalVersion, {}),
  // ---- Security incidents (FEAT-072 §3) ----
  incidents: (params: { status?: OpsIncidentFilter; cursor?: string }) =>
    request('GET', `/incidents${queryString({ ...params })}`, OpsIncidentList),
  incident: (id: string) => request('GET', incidentBase(id), OpsIncident),
  recordIncident: (body: OpsIncidentCreate) => request('POST', '/incidents', OpsIncident, body),
  updateIncident: (id: string, body: OpsIncidentUpdate) =>
    request('PATCH', incidentBase(id), OpsIncident, body),
  setIncidentStatus: (id: string, body: OpsIncidentStatusBody) =>
    request('POST', `${incidentBase(id)}/status`, OpsIncident, body),
  addIncidentTenants: (id: string, tenantIds: string[]) =>
    request('POST', `${incidentBase(id)}/tenants`, OpsIncident, { tenantIds }),
  assessIncidentTenant: (id: string, tenantId: string, body: OpsIncidentTenantBody) =>
    request(
      'PATCH',
      `${incidentBase(id)}/tenants/${encodeURIComponent(tenantId)}`,
      OpsIncident,
      body,
    ),
  noticePreview: (id: string, tenantId: string, kind: IncidentNoticeKind) =>
    request(
      'GET',
      `${incidentBase(id)}/tenants/${encodeURIComponent(tenantId)}/notice-preview${queryString({ kind })}`,
      OpsIncidentNoticePreview,
    ),
  /** Step-up (D4); 202 with the incident. */
  queueNotice: (id: string, tenantId: string, kind: IncidentNoticeKind) =>
    request(
      'POST',
      `${incidentBase(id)}/tenants/${encodeURIComponent(tenantId)}/notices`,
      OpsIncident,
      { kind },
    ),
  noteIncident: (id: string, note: string) =>
    request('POST', `${incidentBase(id)}/notes`, OpsIncident, { note }),
  // ---- Support access (FEAT-063 §5.3): read-only, under the business's grant ----
  startSupport: (id: string) => request('POST', `${supportBase(id)}/sessions`, SupportSession, {}),
  supportSession: (id: string) => request('GET', `${supportBase(id)}/session`, SupportSession),
  endSupport: async (id: string) => {
    await send('POST', `${supportBase(id)}/end`, {});
  },
  supportConversations: (
    id: string,
    params: { view: InboxView; channel?: ConversationChannel; cursor?: string },
  ) =>
    request(
      'GET',
      `${supportBase(id)}/conversations${queryString({ ...params })}`,
      SupportConversationPage,
    ),
  supportConversation: (id: string, cid: string) =>
    request(
      'GET',
      `${supportBase(id)}/conversations/${encodeURIComponent(cid)}`,
      SupportConversation,
    ),
  supportMessages: (id: string, cid: string, before: number) =>
    request(
      'GET',
      `${supportBase(id)}/conversations/${encodeURIComponent(cid)}/messages${queryString({ before })}`,
      ThreadPage,
    ),
  supportFacts: (
    id: string,
    params: { q?: string; status?: FactStatus; type?: FactType; cursor?: string },
  ) => request('GET', `${supportBase(id)}/facts${queryString({ ...params })}`, FactList),
  supportSources: (id: string) => request('GET', `${supportBase(id)}/sources`, SourceList),
};

const incidentBase = (id: string) => `/incidents/${encodeURIComponent(id)}`;
const supportBase = (id: string) => `/tenants/${encodeURIComponent(id)}/support`;

export const ME_KEY = ['ops-me'];
