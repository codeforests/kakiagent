import { count, fairUseLevel } from '../lib/format.ts';

/**
 * Conversations against fair use (ui-design SCR-OPS-002 column 4): `role="meter"` on the
 * dashboard's progress track; amber from 80 %, red above 100 % with "Over fair use" in text,
 * so colour is never the only signal.
 */
export function FairUseMeter({ used, fairUse }: { used: number; fairUse: number }) {
  const level = fairUseLevel(used, fairUse);
  const pct = Math.min(100, Math.round((used / fairUse) * 100));
  return (
    <div className="fair-use">
      <span className="num">
        {count(used)} / {count(fairUse)}
      </span>
      <div
        className={`progress meter meter--${level}`}
        role="meter"
        aria-valuemin={0}
        aria-valuemax={fairUse}
        aria-valuenow={Math.min(used, fairUse)}
        aria-valuetext={`${count(used)} of ${count(fairUse)} conversations`}
        aria-label="Conversations this month"
      >
        <div className="progress__bar" style={{ width: `${pct}%` }} />
      </div>
      {level === 'over' && <span className="fair-use__over">Over fair use</span>}
    </div>
  );
}
