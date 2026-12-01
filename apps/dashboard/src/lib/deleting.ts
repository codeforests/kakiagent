import type { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api.ts';

/**
 * A tenant route refused with 403 `tenant_deleting` (FEAT-010 §5.4): the business was scheduled
 * for deletion, maybe in another tab. Refetch `/me`, whose `tenant.status` makes the shell show
 * the scheduled state (Owner) or the closed page (everyone else). True when handled.
 */
export function refetchMeIfDeleting(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
  err: unknown,
) {
  if (!(err instanceof ApiError) || err.status !== 403 || err.code !== 'tenant_deleting')
    return false;
  void queryClient.invalidateQueries({ queryKey: ['me'] });
  return true;
}

/** The closed page's text for every member except the Owner (SCR-APP-059, D5). */
export function closedText(date: string, ownerName: string | null | undefined): string {
  return `The Owner has scheduled this business for deletion on ${date}. Until then only the Owner can restore it. Contact ${ownerName || 'the Owner'} if you think this is a mistake.`;
}
