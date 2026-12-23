import type { PlanLimitError } from '@kaki/contracts';
import { Link } from 'react-router';
import { limitPromptText } from '../lib/plan.ts';
import { PauseIcon } from '../shell/ai-status.tsx';

/**
 * The upgrade prompt (FEAT-067 ui-design `PlanLimitPrompt`): an inline warning where a
 * `plan_limit` refusal happens, or before the action when the plan already shows the limit
 * reached (the action is then disabled with this as its description, through `id`).
 */
export function PlanLimitPrompt({
  limit,
  id,
  live = false,
}: {
  limit: Omit<PlanLimitError, 'error'>;
  id?: string;
  /** After a refused action: announce it (`role="alert"`); before one, a static note. */
  live?: boolean;
}) {
  return (
    <div
      className="alert alert--warning plan-limit"
      id={id}
      role={live ? 'alert' : undefined}
      data-testid="plan-limit"
    >
      <p>{limitPromptText(limit)}</p>
      <Link to="/settings/plan">See plan and usage</Link>
    </div>
  );
}

/** "Paused" by the plan (FEAT-067 ui-design): a neutral chip beside a source's status. */
export function PausedChip() {
  return (
    <span className="chip chip--neutral paused-chip" data-testid="paused-chip">
      <PauseIcon size={14} />
      Paused
    </span>
  );
}
