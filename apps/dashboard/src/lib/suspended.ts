import type { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api.ts';

/**
 * A tenant route refused with 403 `tenant_suspended` (FEAT-070 §5.5): refetch `/me`, whose
 * `tenant.status` makes the shell show the suspended page (SCR-APP-059). True when handled.
 */
export function refetchMeIfSuspended(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
  err: unknown,
) {
  if (!(err instanceof ApiError) || err.status !== 403 || err.code !== 'tenant_suspended')
    return false;
  void queryClient.invalidateQueries({ queryKey: ['me'] });
  return true;
}
