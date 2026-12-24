import type { TermsStatus } from '@kaki/contracts';
import { Button } from '@kaki/ui';
import { useEffect, useRef } from 'react';
import { useSignOut } from '../lib/sign-out.ts';
import { gateDate } from '../lib/terms.ts';
import { AcceptTermsForm } from '../pages/terms-parts.tsx';

/**
 * The re-acceptance gate (AUTH-08, D4; FEAT-073 ui-design): rendered by the shell in place of
 * the page for the Owner while a material version is in effect and not accepted. The team
 * and the assistant keep working; only the Owner's dashboard waits.
 */
export function TermsGate({ terms, onAccepted }: { terms: TermsStatus; onAccepted: () => void }) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const signOut = useSignOut();
  useEffect(() => {
    titleRef.current?.focus();
  }, []);
  return (
    <div className="terms-gate" data-testid="terms-gate">
      <h1 className="page-title" ref={titleRef} tabIndex={-1}>
        Accept the updated terms to continue
      </h1>
      <p className="page-lede">
        These changes took effect on {gateDate(terms)}. Your team and your assistant keep working;
        you can use the dashboard once you accept.
      </p>
      <AcceptTermsForm
        terms={terms}
        idPrefix="terms-gate"
        submitLabel="Accept and continue"
        secondary={
          <Button
            type="button"
            variant="secondary"
            disabled={signOut.isPending}
            onClick={() => signOut.mutate()}
          >
            Sign out
          </Button>
        }
        onAccepted={onAccepted}
      />
    </div>
  );
}
