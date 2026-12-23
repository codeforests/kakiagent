import { Meter } from '@kaki/ui';

/** Conversations against fair use (ui-design SCR-OPS-002 column 4): `Meter` from `@kaki/ui`. */
export function FairUseMeter({ used, fairUse }: { used: number; fairUse: number }) {
  return (
    <div className="fair-use">
      <Meter
        label="Conversations this month"
        used={used}
        limit={fairUse}
        unit="conversations"
        fairUse
      />
    </div>
  );
}
