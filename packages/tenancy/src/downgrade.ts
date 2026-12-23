import type { DowngradePreview, PendingDowngrade } from '@kaki/contracts';
import { sql, type Tx } from '@kaki/db';
import { audit, auditCode } from '@kaki/governance';
import { enqueueStage, type SourceStage } from '@kaki/kb';
import { notify } from '@kaki/platform/notifications';
import { PLAN_LIMITS, type LimitedMetric, type PlanTier } from './admin/plans.js';
import { assertRoom } from './limits.js';

/**
 * Pending downgrades and paused items, the dashboard's side (DSH-07, UC-34 3a; FEAT-067 §5.2):
 * the preview, the Owner's selection, apply now, the scheduler's apply and resume. Every
 * function runs in the caller's tenant transaction; capability checks are the API's (D7).
 * Applying goes only through SQL `plan_downgrade_apply()`, which also computes the default
 * selection (`plan_downgrade_default()`, D5), so preview and apply agree by construction.
 */

export class NoPendingDowngradeError extends Error {}
/** 409 `state_changed`: the selection or apply named an old version. */
export class DowngradeChangedError extends Error {}
/** 400 `invalid_selection`: an ID that isn't a pausable source or channel of the tenant. */
export class InvalidSelectionError extends Error {}
/** 422 `over_limit`: the selection keeps more than the new plan holds. */
export class OverLimitError extends Error {
  constructor(
    readonly metric: LimitedMetric,
    readonly limit: number,
    readonly keep: number,
  ) {
    super(`over limit: ${metric}`);
  }
}
/** 404 `not_paused`: nothing paused by that ID. */
export class NotPausedError extends Error {}

interface PendingRow extends Record<string, unknown> {
  id: string;
  from_plan: PlanTier;
  to_plan: PlanTier;
  effective_at: Date;
  chosen_at: Date | null;
  chosen_by: string | null;
  keep_source_ids: string[] | null;
  keep_channel_ids: string[] | null;
  requested_by: string | null;
  version: number;
}

const iso = (d: Date | string) => new Date(d).toISOString();

async function pendingRow(tx: Tx, lock = false): Promise<PendingRow | null> {
  const { rows } = await tx.execute<PendingRow>(
    sql`select id, from_plan, to_plan, effective_at, chosen_at, chosen_by, keep_source_ids,
               keep_channel_ids, requested_by, version
          from plan_downgrades where state = 'pending'
          ${lock ? sql`for update` : sql``}`,
  );
  return rows[0] ?? null;
}

/** The pending downgrade as the contract shows it; `chosenBy.name` is filled by the caller. */
export async function pendingDowngrade(tx: Tx): Promise<PendingDowngrade | null> {
  const r = await pendingRow(tx);
  return r ? toPending(r) : null;
}

function toPending(r: PendingRow): PendingDowngrade {
  return {
    id: r.id,
    from: r.from_plan,
    to: r.to_plan,
    effectiveAt: iso(r.effective_at),
    chosenAt: r.chosen_at ? iso(r.chosen_at) : null,
    chosenBy: r.chosen_by ? { userId: r.chosen_by, name: null } : null,
    version: r.version,
  };
}

interface CandidateSource extends Record<string, unknown> {
  id: string;
  kind: string;
  name: string;
  pages: number;
  facts_count: number;
  created_at: Date;
}
interface CandidateChannel extends Record<string, unknown> {
  id: string;
  kind: string;
  state: 'live' | 'offline';
  state_changed_at: Date | null;
}

async function candidates(tx: Tx, tenantId: string, to: PlanTier) {
  const sources = (
    await tx.execute<CandidateSource>(
      sql`select id, kind, name, facts_count, created_at,
                 plan_source_pages(kind, status, pages_included, page_limit) as pages
            from kb_sources
           where paused_at is null and kind in ('website', 'file', 'spreadsheet', 'chat')
           order by created_at, id`,
    )
  ).rows;
  const channels = (
    await tx.execute<CandidateChannel>(
      sql`select id, kind, state, state_changed_at from channel_connections
           where kind <> 'widget' and plan_paused_at is null
           order by state_changed_at nulls last, created_at, id`,
    )
  ).rows;
  const defaults = (
    await tx.execute<{ kind: 'source' | 'channel'; id: string; keep: boolean }>(
      sql`select kind, id, keep from plan_downgrade_default(${tenantId}, ${to})`,
    )
  ).rows;
  return { sources, channels, defaults: new Map(defaults.map((d) => [d.id, d.keep])) };
}

function totals(
  sources: CandidateSource[],
  channels: CandidateChannel[],
  keep: (id: string) => boolean,
) {
  let pages = 0;
  let files = 0;
  for (const s of sources)
    if (keep(s.id)) {
      if (s.kind === 'website') pages += Number(s.pages);
      else files += 1;
    }
  const live = channels.filter((c) => c.state === 'live' && keep(c.id)).length;
  return { pages, files, channels: live };
}

function overOf(to: PlanTier, keep: { pages: number; files: number; channels: number }) {
  for (const m of ['pages', 'files', 'channels'] as const) {
    const l = PLAN_LIMITS[to][m];
    if (l !== null && keep[m] > l) return { metric: m, limit: l, keep: keep[m] };
  }
  return null;
}

/**
 * What the pending downgrade would pause (`GET /plan/downgrade`): the Owner's saved
 * selection, or the default. Items added or taken live after the Owner chose are kept, as
 * `plan_downgrade_apply()` keeps them. Offline channels are listed and never paused.
 */
export async function previewDowngrade(tx: Tx, tenantId: string): Promise<DowngradePreview> {
  const p = await pendingRow(tx);
  if (!p) throw new NoPendingDowngradeError();
  return previewOf(tx, tenantId, p);
}

async function previewOf(tx: Tx, tenantId: string, p: PendingRow): Promise<DowngradePreview> {
  const { sources, channels, defaults } = await candidates(tx, tenantId, p.to_plan);
  const chosen = p.chosen_at ? new Date(p.chosen_at) : null;
  const keepS = new Set(p.keep_source_ids ?? []);
  const keepC = new Set(p.keep_channel_ids ?? []);
  const keepSource = (s: CandidateSource) =>
    chosen ? keepS.has(s.id) || new Date(s.created_at) > chosen : defaults.get(s.id) !== false;
  const keepChannel = (c: CandidateChannel) =>
    c.state !== 'live' ||
    (chosen
      ? keepC.has(c.id) || (c.state_changed_at !== null && new Date(c.state_changed_at) > chosen)
      : defaults.get(c.id) !== false);
  const kept = new Set([
    ...sources.filter(keepSource).map((s) => s.id),
    ...channels.filter(keepChannel).map((c) => c.id),
  ]);
  const keep = totals(sources, channels, (id) => kept.has(id));
  return {
    to: p.to_plan,
    limits: PLAN_LIMITS[p.to_plan],
    sources: sources.map((s) => ({
      id: s.id,
      kind: s.kind,
      name: s.name,
      pages: Number(s.pages),
      factsCount: Number(s.facts_count),
      createdAt: iso(s.created_at),
      keep: kept.has(s.id),
    })),
    channels: channels.map((c) => ({
      id: c.id,
      kind: c.kind,
      state: c.state,
      keep: kept.has(c.id),
    })),
    keep,
    fits: overOf(p.to_plan, keep) === null,
  };
}

export interface OwnerActor {
  tenantId: string;
  userId: string;
}

/** The Owner's selection (`PUT /plan/downgrade`): within the new limits, compare-and-set. */
export async function saveSelection(
  tx: Tx,
  s: OwnerActor,
  body: { keepSourceIds: string[]; keepChannelIds: string[]; version: number },
): Promise<DowngradePreview> {
  const p = await pendingRow(tx, true);
  if (!p) throw new NoPendingDowngradeError();
  if (p.version !== body.version) throw new DowngradeChangedError();
  const { sources, channels } = await candidates(tx, s.tenantId, p.to_plan);
  const ids = new Set([...sources.map((x) => x.id), ...channels.map((x) => x.id)]);
  const keepSourceIds = [...new Set(body.keepSourceIds)];
  // Offline channels are never paused, so they are always kept.
  const keepChannelIds = [
    ...new Set([
      ...body.keepChannelIds,
      ...channels.filter((c) => c.state !== 'live').map((c) => c.id),
    ]),
  ];
  const sourceIds = new Set(sources.map((x) => x.id));
  const channelIds = new Set(channels.map((x) => x.id));
  if (
    !keepSourceIds.every((id) => sourceIds.has(id)) ||
    !body.keepChannelIds.every((id) => channelIds.has(id) && ids.has(id))
  )
    throw new InvalidSelectionError();
  const kept = new Set([...keepSourceIds, ...keepChannelIds]);
  const keep = totals(sources, channels, (id) => kept.has(id));
  const over = overOf(p.to_plan, keep);
  if (over) throw new OverLimitError(over.metric, over.limit, over.keep);
  const { rows } = await tx.execute<PendingRow>(
    sql`update plan_downgrades
           set keep_source_ids = ${`{${keepSourceIds.join(',')}}`}::uuid[],
               keep_channel_ids = ${`{${keepChannelIds.join(',')}}`}::uuid[],
               chosen_by = ${s.userId}, chosen_at = now(), version = version + 1
         where id = ${p.id} and version = ${p.version}
        returning id, from_plan, to_plan, effective_at, chosen_at, chosen_by, keep_source_ids,
                  keep_channel_ids, requested_by, version`,
  );
  if (!rows[0]) throw new DowngradeChangedError();
  await audit.append(tx, s.tenantId, {
    action: 'plan.downgrade_choice_saved',
    actorType: 'user',
    actorId: s.userId,
    subjectType: 'tenant',
    subjectId: s.tenantId,
    payload: {
      keptSources: keepSourceIds.length,
      pausedSources: sources.length - sources.filter((x) => kept.has(x.id)).length,
      keptChannels: keep.channels,
    },
  });
  return previewOf(tx, s.tenantId, rows[0]);
}

async function ownerOf(tx: Tx): Promise<string | null> {
  const { rows } = await tx.execute<{ user_id: string }>(
    sql`select user_id from memberships where role = 'owner' and status = 'active'`,
  );
  return rows[0]?.user_id ?? null;
}

/**
 * Applies a pending downgrade through `plan_downgrade_apply()`: the chain entry (codes and
 * counts) and the Owner's `plan_downgrade_applied` alert in the same transaction (ADR-012).
 */
async function apply(
  tx: Tx,
  tenantId: string,
  id: string,
  by: { kind: 'owner'; userId: string } | { kind: 'scheduler'; ownerId: string | null },
) {
  const { rows } = await tx.execute<{
    from_plan: PlanTier;
    to_plan: PlanTier;
    paused_sources: number;
    paused_channels: number;
  }>(sql`select * from plan_downgrade_apply(${tenantId}, ${id}, ${by.kind})`);
  const r = rows[0]!;
  await audit.append(tx, tenantId, {
    action: 'plan.downgrade_applied',
    actorType: by.kind === 'owner' ? 'user' : 'system',
    actorId: by.kind === 'owner' ? by.userId : 'scheduler',
    subjectType: 'tenant',
    subjectId: tenantId,
    payload: {
      from: auditCode(r.from_plan),
      to: auditCode(r.to_plan),
      pausedSources: r.paused_sources,
      pausedChannels: r.paused_channels,
      by: auditCode(by.kind),
    },
  });
  const ownerId = by.kind === 'owner' ? by.userId : (by.ownerId ?? (await ownerOf(tx)));
  if (ownerId)
    await notify(tx, {
      tenantId,
      kind: 'plan_downgrade_applied',
      recipients: [ownerId],
      subject: { type: 'plan', id },
      dedupeKey: `plan_downgrade_applied:${id}`,
    });
  return r;
}

/** `POST /plan/downgrade/apply`: the Owner applies now with the saved (or default) selection. */
export async function applyNow(tx: Tx, s: OwnerActor, version: number) {
  const p = await pendingRow(tx, true);
  if (!p) throw new NoPendingDowngradeError();
  if (p.version !== version) throw new DowngradeChangedError();
  return apply(tx, s.tenantId, p.id, { kind: 'owner', userId: s.userId });
}

/**
 * The scheduler's apply of a due downgrade (§5.3), in the tenant's own transaction; false when
 * it is no longer pending (cancelled or applied since it was listed).
 */
export async function applyDue(
  tx: Tx,
  tenantId: string,
  id: string,
  ownerId: string | null,
): Promise<boolean> {
  // The outbox zone can't lock the row; plan_downgrade_apply() locks it and refuses (KP001)
  // one that stopped being pending in between.
  const p = await pendingRow(tx);
  if (!p || p.id !== id) return false;
  await apply(tx, tenantId, id, { kind: 'scheduler', ownerId });
  return true;
}

/**
 * `POST /plan/resume` (D6, AC-9): brings back a paused source (its facts reach visitors again;
 * a stage that waited is queued again) or a paused channel (still offline; the Owner takes it
 * live as usual). Needs room under the plan.
 */
export async function resume(
  tx: Tx,
  s: OwnerActor,
  kind: 'source' | 'channel',
  id: string,
): Promise<void> {
  if (kind === 'source') {
    const { rows } = await tx.execute<{
      id: string;
      kind: string;
      status: string;
      stage: string | null;
      attempt: number;
      pages: number;
    }>(
      sql`select id, kind, status, stage, attempt,
                 plan_source_pages(kind, status, pages_included, page_limit) as pages
            from kb_sources where id = ${id} and paused_at is not null for update`,
    );
    const src = rows[0];
    if (!src) throw new NotPausedError();
    if (src.kind === 'website') await assertRoom(tx, s.tenantId, 'pages', Number(src.pages));
    else await assertRoom(tx, s.tenantId, 'files', 1);
    await tx.execute(
      sql`update kb_sources set paused_at = null, updated_at = now() where id = ${id}`,
    );
    // A stage skipped while paused is queued again; `map` waits for the Owner's mapping.
    if (src.status === 'queued' && src.stage && src.stage !== 'map')
      await enqueueStage(
        tx,
        { tenantId: s.tenantId, id, attempt: src.attempt },
        src.stage as SourceStage,
      );
    await audit.append(tx, s.tenantId, {
      action: 'plan.source_resumed',
      actorType: 'user',
      actorId: s.userId,
      subjectType: 'kb_source',
      subjectId: id,
      payload: { kind: auditCode(src.kind) },
    });
    return;
  }
  const { rows } = await tx.execute<{ id: string; kind: string }>(
    sql`select id, kind from channel_connections
         where id = ${id} and plan_paused_at is not null for update`,
  );
  const ch = rows[0];
  if (!ch) throw new NotPausedError();
  await assertRoom(tx, s.tenantId, 'channels', 1);
  await tx.execute(
    sql`update channel_connections set plan_paused_at = null, updated_at = now() where id = ${id}`,
  );
  await audit.append(tx, s.tenantId, {
    action: 'plan.channel_resumed',
    actorType: 'user',
    actorId: s.userId,
    subjectType: 'channel',
    subjectId: id,
    payload: { kind: auditCode(ch.kind) },
  });
}
