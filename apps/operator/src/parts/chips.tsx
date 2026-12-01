import type { OpsTenantRow } from '@kaki/contracts';
import { planLabel } from '../lib/format.ts';

/** The plan chip with its caption ("Growth trial" · "3 days left"). */
export function PlanChip({
  row,
  caption = true,
}: {
  row: Pick<OpsTenantRow, 'plan' | 'planState' | 'trialEndsAt'>;
  caption?: boolean;
}) {
  const p = planLabel(row);
  return (
    <span className="chip-stack">
      <span className={`chip chip--${p.tone}`}>{p.text}</span>
      {caption && p.caption && <span className="caption">{p.caption}</span>}
    </span>
  );
}

export function StateChip({ status }: { status: 'active' | 'suspended' | 'deleting' }) {
  return status === 'suspended' ? (
    <span className="chip chip--danger">Suspended</span>
  ) : status === 'deleting' ? (
    <span className="chip chip--danger">Deleting</span>
  ) : (
    <span className="chip chip--success">Active</span>
  );
}

/** Channel counts as text with decorative dots: "3 live", "1 problem", "None connected". */
export function ChannelDots({ c }: { c: { live: number; offline: number; degraded: number } }) {
  if (!c.live && !c.offline && !c.degraded) return <span className="caption">None connected</span>;
  return (
    <span className="channel-dots">
      {c.live > 0 && (
        <span>
          <span className="dot dot--success" aria-hidden="true" />
          {c.live} live
        </span>
      )}
      {c.degraded > 0 && (
        <span>
          <span className="dot dot--danger" aria-hidden="true" />
          {c.degraded} {c.degraded === 1 ? 'problem' : 'problems'}
        </span>
      )}
      {c.offline > 0 && (
        <span>
          <span className="dot dot--neutral" aria-hidden="true" />
          {c.offline} offline
        </span>
      )}
    </span>
  );
}
