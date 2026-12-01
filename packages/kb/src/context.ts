import type { Tx } from '@kaki/db';

/**
 * Scope-typed contexts (ADR-009). Visitor-scope functions take a `VisitorKbContext`,
 * dashboard functions a `DashboardKbContext`; the literal `scope` makes them
 * incompatible, so a visitor path cannot call a dashboard function. The database
 * grants back this up: the visitor role can't read `facts` at all.
 */
export interface DashboardKbContext {
  readonly scope: 'dashboard';
  tx: Tx;
  tenantId: string;
  userId: string;
}

export interface VisitorKbContext {
  readonly scope: 'visitor';
  tx: Tx;
  tenantId: string;
  conversationId: string;
}

/**
 * Coaching (AGT-17; FEAT-027 §5.1): the owner's playground in the dashboard trust zone.
 * Its own scope, so neither a visitor path nor a plain dashboard call can use it.
 */
export interface CoachingKbContext {
  readonly scope: 'coaching';
  tx: Tx;
  tenantId: string;
  userId: string;
  sessionId: string;
}

/** The ingest worker's stages (FEAT-012): one source's run, in the ingest trust zone. */
export interface IngestKbContext {
  readonly scope: 'ingest';
  tx: Tx;
  tenantId: string;
  sourceId: string;
}

/**
 * Support access (DSH-06; FEAT-063 §5.3): an operator's read-only view under a support
 * session, in the operator trust zone (`withSupport`). Only `listFacts`, `listSources` and
 * `sourceFactCounts` accept it; the zone has no write grant on any kb table.
 */
export interface SupportKbContext {
  readonly scope: 'support';
  tx: Tx;
  tenantId: string;
  operatorId: string;
}

export const supportKb = (tx: Tx, tenantId: string, operatorId: string): SupportKbContext => ({
  scope: 'support',
  tx,
  tenantId,
  operatorId,
});

export const dashboardKb = (tx: Tx, tenantId: string, userId: string): DashboardKbContext => ({
  scope: 'dashboard',
  tx,
  tenantId,
  userId,
});

export const visitorKb = (tx: Tx, tenantId: string, conversationId: string): VisitorKbContext => ({
  scope: 'visitor',
  tx,
  tenantId,
  conversationId,
});

export const ingestKb = (tx: Tx, tenantId: string, sourceId: string): IngestKbContext => ({
  scope: 'ingest',
  tx,
  tenantId,
  sourceId,
});

export const coachingKb = (
  tx: Tx,
  tenantId: string,
  userId: string,
  sessionId: string,
): CoachingKbContext => ({ scope: 'coaching', tx, tenantId, userId, sessionId });
