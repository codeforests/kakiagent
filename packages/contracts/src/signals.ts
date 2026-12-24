/**
 * Widget interaction signals without Zod (GOV-13, FEAT-071 §3, D3): the panel builds the
 * header and the api reads it, so both share this file and the panel stays within its budget
 * (ADR-016). `@kaki/contracts/signals`.
 *
 * Value `v1;w<0|1>;i<0|1>;t<ms>`: `w` is `navigator.webdriver`, `i` a trusted `keydown` or
 * `pointerdown` inside the panel before the first send, `t` the ms from panel open to that
 * send (capped at `SIGNALS_MAX_MS`).
 */

export const WIDGET_SIGNALS_HEADER = 'x-kaki-signals';
export const SIGNALS_MAX_MS = 600_000;

export interface WidgetSignals {
  webdriver: boolean;
  interacted: boolean;
  /** Milliseconds from panel open to the first send, 0–`SIGNALS_MAX_MS`. */
  elapsedMs: number;
}

export function formatSignals(s: WidgetSignals): string {
  const t = Math.min(SIGNALS_MAX_MS, Math.max(0, Math.round(s.elapsedMs)));
  return `v1;w${s.webdriver ? 1 : 0};i${s.interacted ? 1 : 0};t${t}`;
}

const SIGNALS_RE = /^v1;w([01]);i([01]);t(\d{1,6})$/;

/** The parsed header, or null when it is missing or not exactly the v1 shape. */
export function parseSignals(raw: string | null | undefined): WidgetSignals | null {
  if (typeof raw !== 'string') return null;
  const m = SIGNALS_RE.exec(raw.trim());
  if (!m) return null;
  const t = Number(m[3]);
  if (t > SIGNALS_MAX_MS) return null;
  return { webdriver: m[1] === '1', interacted: m[2] === '1', elapsedMs: t };
}

/** Shorter than this from open to first send looks automated (D3). */
export const SIGNALS_MIN_HUMAN_MS = 800;

/**
 * A suspect conversation (D3): no or unparsable header, a webdriver browser nobody typed or
 * pointed in, or a first send faster than a person types. Suspects are served normally.
 */
export function isSuspect(s: WidgetSignals | null): boolean {
  if (!s) return true;
  if (s.webdriver && !s.interacted) return true;
  return s.elapsedMs < SIGNALS_MIN_HUMAN_MS;
}
