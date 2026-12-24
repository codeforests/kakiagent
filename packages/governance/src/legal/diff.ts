import { SNAPSHOT_FIELDS, type SnapshotDiff, type SubProcessorSnapshot } from '@kaki/contracts';
import { SUB_PROCESSORS, TRANSFERS } from '../registry.js';

/** The code registry as a snapshot (FEAT-073 D2): what the next sub-processor version publishes. */
export function registrySnapshot(): SubProcessorSnapshot {
  return {
    subProcessors: SUB_PROCESSORS.map((s) => ({ ...s })),
    transfers: TRANSFERS.map((t) => ({ ...t })),
  };
}

/**
 * The snapshot with its fields in a fixed order: jsonb stores object keys in its own order, so
 * a stored snapshot must be rebuilt before it is compared or shown.
 */
export function normalizeSnapshot(s: SubProcessorSnapshot): SubProcessorSnapshot {
  return {
    subProcessors: s.subProcessors.map(({ name, service, purpose, location, dataAtRest }) => ({
      name,
      service,
      purpose,
      location,
      dataAtRest,
    })),
    transfers: s.transfers.map(({ data, from, to, purpose, safeguard, retention }) => ({
      data,
      from,
      to,
      purpose,
      safeguard,
      retention,
    })),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What changes from `prev` to `next` (FEAT-073 §3, D3). Sub-processors are keyed by name.
 * `needsNotice`: one is added, a location or data-at-rest flag changes, or a transfer is added
 * or goes somewhere new (no earlier transfer of the same data to the same place). Pure.
 */
export function snapshotDiff(prev: SubProcessorSnapshot, next: SubProcessorSnapshot): SnapshotDiff {
  const before = new Map(prev.subProcessors.map((s) => [s.name, s]));
  const after = new Set(next.subProcessors.map((s) => s.name));
  const added: string[] = [];
  const changed: SnapshotDiff['changed'] = [];
  for (const s of next.subProcessors) {
    const p = before.get(s.name);
    if (!p) {
      added.push(s.name);
      continue;
    }
    const fields = SNAPSHOT_FIELDS.filter((f) => p[f] !== s[f]);
    if (fields.length > 0) changed.push({ name: s.name, fields });
  }
  const removed = prev.subProcessors.filter((s) => !after.has(s.name)).map((s) => s.name);
  const transfersChanged = !same(
    normalizeSnapshot(prev).transfers,
    normalizeSnapshot(next).transfers,
  );
  const newTransfer = next.transfers.some(
    (t) => !prev.transfers.some((p) => p.data === t.data && p.to === t.to),
  );
  const moved = changed.some(
    (c) => c.fields.includes('location') || c.fields.includes('dataAtRest'),
  );
  return {
    added,
    removed,
    changed,
    transfersChanged,
    needsNotice: added.length > 0 || moved || newTransfer,
  };
}

/** True when nothing differs at all (409 `no_changes`). */
export function snapshotsEqual(a: SubProcessorSnapshot, b: SubProcessorSnapshot): boolean {
  return same(normalizeSnapshot(a), normalizeSnapshot(b));
}
