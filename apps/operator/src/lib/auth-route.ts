import { OpsApiError } from './api.ts';

/**
 * The page an error sends the operator to (FEAT-070 §5.6): 401 → sign-in (`ended` when the
 * session expired), 403 `two_step_required` → the challenge; null for every other error.
 */
export function authRedirect(err: unknown): { path: string; ended: boolean } | null {
  if (!(err instanceof OpsApiError)) return null;
  if (err.status === 401) return { path: '/sign-in', ended: err.code === 'expired' };
  if (err.status === 403 && err.code === 'two_step_required')
    return { path: '/two-step', ended: false };
  return null;
}

/** The link's token: `#token=…` as emailed (or `?token=…`). */
export function tokenFrom(hash: string, search: string) {
  const fromHash = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return fromHash ?? new URLSearchParams(search).get('token');
}
