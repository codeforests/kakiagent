import type { IncidentOutcome, IncidentStatus, IncidentTenantState } from '@kaki/contracts';
import { RUNBOOK_URL, TENANT_STATE_TEXT, statusText } from '../lib/incidents.ts';

// 24-px outline icons (design.md §2.4), always beside their text; never colour alone.
const ICON = {
  shield: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  alert: 'M12 3l9 16H3zM12 10v4M12 17h.01',
  check: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
  dash: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12h8',
  question:
    'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.7M12 17h.01',
  danger: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8v5M12 16h.01',
  // FEAT-073 legal documents.
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
} as const;

export function Icon({ name }: { name: keyof typeof ICON }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICON[name]} />
    </svg>
  );
}

const STATUS_LOOK: Record<IncidentStatus, [string, keyof typeof ICON]> = {
  suspected: ['info', 'question'],
  assessing: ['warning', 'search'],
  confirmed: ['danger', 'alert'],
  closed: ['neutral', 'check'],
};

/** Status badge: icon and text ("Closed: breach"). */
export function IncidentStatusChip({
  i,
}: {
  i: { status: IncidentStatus; outcome: IncidentOutcome | null };
}) {
  const [tone, icon] = STATUS_LOOK[i.status];
  return (
    <span className={`chip chip--${tone} status-chip`}>
      <Icon name={icon} />
      {statusText(i)}
    </span>
  );
}

const STATE_LOOK: Record<IncidentTenantState, [string, keyof typeof ICON]> = {
  possible: ['info', 'question'],
  affected: ['danger', 'alert'],
  not_affected: ['neutral', 'dash'],
};

export function TenantStateChip({ state }: { state: IncidentTenantState }) {
  const [tone, icon] = STATE_LOOK[state];
  return (
    <span className={`chip chip--${tone} status-chip`}>
      <Icon name={icon} />
      {TENANT_STATE_TEXT[state]}
    </span>
  );
}

/** "Overdue since …" with the warning icon; the word carries it, not the colour. */
export function OverdueText({ text }: { text: string }) {
  return (
    <span className="incident-flag incident-flag--warning">
      <Icon name="alert" />
      {text}
    </span>
  );
}

export function FailedText({ text }: { text: string }) {
  return (
    <span className="incident-flag incident-flag--danger">
      <Icon name="danger" />
      {text}
    </span>
  );
}

export function RunbookLink() {
  return (
    <a href={RUNBOOK_URL} target="_blank" rel="noopener noreferrer">
      Incident runbook<span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
