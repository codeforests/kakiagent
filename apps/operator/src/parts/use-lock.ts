import { useEffect, useState } from 'react';

/** A 423 `locked` lasts until `until`; the field re-enables itself then (no reload needed). */
export function useLockClock() {
  const [until, setUntil] = useState<number | null>(null);
  useEffect(() => {
    if (until === null) return;
    const ms = Math.max(0, until - Date.now());
    const timer = setTimeout(() => setUntil(null), ms);
    return () => clearTimeout(timer);
  }, [until]);
  return {
    locked: until !== null,
    lockUntil: (iso: string | null) =>
      setUntil(iso ? new Date(iso).getTime() : Date.now() + 15 * 60_000),
    clear: () => setUntil(null),
  };
}
