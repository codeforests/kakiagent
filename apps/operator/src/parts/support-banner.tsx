import type { SupportSession } from '@kaki/contracts';
import { Button } from '@kaki/ui';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { api } from '../lib/api.ts';
import { dateTime } from '../lib/format.ts';

/**
 * design.md §4.7 `support-access-banner` (FEAT-063 ui-design SCR-OPS-004): on every page of a
 * support session, not dismissible; "End session" ends it and goes back to the tenant page.
 */
export function SupportBanner({ session }: { session: SupportSession }) {
  const navigate = useNavigate();
  const back = `/tenants/${session.tenant.id}`;
  const end = useMutation({
    mutationFn: () => api.endSupport(session.tenant.id),
    onSettled: () => void navigate(back, { state: { toast: { text: 'Support session ended.' } } }),
  });
  return (
    <div
      className="banner banner--info support-banner"
      role="region"
      aria-label="Support session"
      data-testid="ops-support-banner"
    >
      <p className="banner__text">
        Support access to <strong>{session.tenant.name}</strong> · read-only · expires{' '}
        {dateTime(session.expiresAt)} · granted by {session.grantedByName ?? 'a former member'}
      </p>
      <Button
        variant="secondary"
        className="banner__action"
        disabled={end.isPending}
        aria-busy={end.isPending || undefined}
        onClick={() => end.mutate()}
      >
        {end.isPending ? 'Ending…' : 'End session'}
      </Button>
    </div>
  );
}
