const COUNT = new Intl.NumberFormat('en-SG');

export type MeterUnit = 'conversations' | 'pages' | 'files' | 'channels';
export type MeterLevel = 'ok' | 'warning' | 'at-limit' | 'over';

export interface MeterProps {
  label: string;
  used: number;
  /** Null = unlimited: the count and "Unlimited", no track. */
  limit: number | null;
  unit: MeterUnit;
  /** A fair-use level, not a limit: past it reads "Over fair use", never "Limit reached". */
  fairUse?: boolean;
  /** Shows the label above the figures (the dashboard); the operator's table cell omits it. */
  showLabel?: boolean;
  caption?: string;
}

/** Normal under 80 %, warning from 80 %, at-limit at 100 % (limits), over past 100 %. */
export function meterLevel(used: number, limit: number, fairUse = false): MeterLevel {
  if (used > limit) return 'over';
  if (!fairUse && used >= limit) return 'at-limit';
  if (used * 5 >= limit * 4) return 'warning';
  return 'ok';
}

const LEVEL_TEXT: Record<MeterLevel, string | null> = {
  ok: null,
  warning: null,
  'at-limit': 'Limit reached',
  over: 'Over the limit',
};

/**
 * Usage against a plan limit or the fair-use level (FEAT-067 ui-design `Meter`; moved from the
 * operator's `FairUseMeter`): `role="meter"` on a progress track, amber from 80 %, red at the
 * limit, and the level always in text too, so colour is never the only signal.
 */
export function Meter({ label, used, limit, unit, fairUse, showLabel, caption }: MeterProps) {
  const head = showLabel ? <span className="kaki-meter__label">{label}</span> : null;
  const note = caption ? <span className="kaki-meter__caption">{caption}</span> : null;
  if (limit === null)
    return (
      <div className="kaki-meter">
        {head}
        <span className="kaki-meter__num">{COUNT.format(used)} · Unlimited</span>
        {note}
      </div>
    );
  const level = meterLevel(used, limit, fairUse);
  const pct = Math.min(100, Math.round((used / limit) * 100));
  const levelText = fairUse && level === 'over' ? 'Over fair use' : LEVEL_TEXT[level];
  return (
    <div className={`kaki-meter kaki-meter--${level}`}>
      {head}
      <span className="kaki-meter__num">
        {COUNT.format(used)} / {COUNT.format(limit)}
      </span>
      <div
        className="kaki-meter__track"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
        aria-valuetext={`${COUNT.format(used)} of ${COUNT.format(limit)} ${unit}`}
        aria-label={label}
      >
        <div className="kaki-meter__bar" style={{ width: `${pct}%` }} />
      </div>
      {levelText && <span className="kaki-meter__level">{levelText}</span>}
      {note}
    </div>
  );
}
