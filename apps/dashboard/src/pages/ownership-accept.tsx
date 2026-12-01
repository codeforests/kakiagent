import type { IncomingTransfer } from '@kaki/contracts';
import { Button, ConfirmDialog, EmptyState, ErrorState, MetaGrid } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError } from '../lib/api.ts';
import { dateText, INCOMING_KEY, incomingErrorText, personName } from '../lib/ownership.ts';
import { ReauthCancelled, useReauthGuard } from '../lib/reauth.ts';
import { resetInboxSearch } from '../lib/search.ts';
import { WORKSPACES_KEY } from '../lib/workspaces.ts';

type Phase = 'switching' | 'ready' | 'declined' | 'gone';

/**
 * `/ownership/accept?workspace=<tenantId>`: SCR-APP-060 Accept ownership (AUTH-06, UC-07;
 * FEAT-010 ui-design), the link in the transfer notification. When the session is on another
 * workspace the user belongs to, the page switches to `workspace` first. Accept needs re-auth;
 * the h1 takes focus on every state change.
 */
export function OwnershipAcceptPage() {
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const workspace = params.get('workspace');
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const [phase, setPhase] = useState<Phase>('switching');
  const [gone, setGone] = useState<string | null>(null);
  const switching = useRef(false);
  // The session is on another workspace than the link's: switch first (members only).
  const needsSwitch = Boolean(me.data && workspace && me.data.tenant?.id !== workspace);
  const current = phase === 'switching' && me.data && !needsSwitch ? 'ready' : phase;

  useEffect(() => {
    if (!needsSwitch || !workspace || switching.current) return;
    switching.current = true;
    void (async () => {
      try {
        const list = await api.workspaces();
        if (!list.workspaces.some((w) => w.id === workspace)) {
          setPhase('gone');
          return;
        }
        const next = await api.switchWorkspace(workspace);
        qc.clear();
        resetInboxSearch();
        qc.setQueryData(['me'], next);
        void qc.invalidateQueries({ queryKey: WORKSPACES_KEY });
      } catch {
        setPhase('gone');
      }
    })();
  }, [needsSwitch, workspace, qc]);

  const incoming = useQuery({
    queryKey: INCOMING_KEY,
    queryFn: api.incomingTransfer,
    enabled: current === 'ready',
    retry: (n, err) => !(err instanceof ApiError) && n < 1,
  });

  const title = useRef<HTMLHeadingElement>(null);
  const t = incoming.data;
  const view: 'loading' | 'error' | 'pending' | 'declined' | 'gone' =
    current === 'gone' || gone !== null
      ? 'gone'
      : current === 'declined'
        ? 'declined'
        : current === 'switching' || incoming.isPending
          ? 'loading'
          : incoming.isError
            ? 'error'
            : t && t.state === 'pending'
              ? 'pending'
              : 'gone';
  useEffect(() => {
    if (view !== 'loading') title.current?.focus();
  }, [view]);

  const business = t?.business ?? me.data?.tenant?.name ?? 'this business';

  if (view === 'loading')
    return (
      <div className="ownership-accept" aria-busy="true">
        <h1 className="page-title" ref={title} tabIndex={-1}>
          Ownership request
        </h1>
        <div className="card stack" aria-label="Loading the request">
          <div className="skeleton-line export-skeleton__line" />
          <div className="skeleton-field export-skeleton__button" />
        </div>
      </div>
    );

  if (view === 'error')
    return (
      <div className="ownership-accept">
        <h1 className="page-title" ref={title} tabIndex={-1}>
          Ownership request
        </h1>
        <ErrorState
          title="We couldn't load the request."
          action={
            <Button variant="secondary" onClick={() => void incoming.refetch()}>
              Try again
            </Button>
          }
        />
      </div>
    );

  if (view === 'declined')
    return (
      <div className="ownership-accept">
        <h1 className="page-title" ref={title} tabIndex={-1}>
          Transfer declined
        </h1>
        <div className="alert alert--info">
          <p>You declined. {personName(t?.from)} stays the Owner.</p>
        </div>
        <div>
          <Button asChild variant="secondary">
            <Link to="/">Go to Home</Link>
          </Button>
        </div>
      </div>
    );

  if (view === 'gone')
    return (
      <div className="ownership-accept">
        <h1 className="page-title" ref={title} tabIndex={-1}>
          Ownership request
        </h1>
        {gone && (
          <div className="alert alert--info">
            <p>{gone}</p>
          </div>
        )}
        <EmptyState
          title="No ownership request waiting"
          action={
            <Button asChild>
              <Link to="/">Go to Home</Link>
            </Button>
          }
        >
          It may have been cancelled or expired.
        </EmptyState>
      </div>
    );

  return (
    <Pending
      transfer={t!}
      business={business}
      titleRef={title}
      onDeclined={() => setPhase('declined')}
      onGone={(text) => setGone(text)}
    />
  );
}

function Pending({
  transfer,
  business,
  titleRef,
  onDeclined,
  onGone,
}: {
  transfer: IncomingTransfer;
  business: string;
  titleRef: React.RefObject<HTMLHeadingElement | null>;
  onDeclined: () => void;
  onGone: (text: string) => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { guard } = useReauthGuard();
  const [declining, setDeclining] = useState(false);
  const from = personName(transfer.from);

  const refused = (err: unknown) => {
    const text = incomingErrorText(err, business);
    if (!text) return false;
    void qc.invalidateQueries({ queryKey: ['me'] });
    onGone(text);
    return true;
  };

  const accept = useMutation({
    mutationFn: () => guard(() => api.acceptTransfer(transfer.id)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: INCOMING_KEY });
      void navigate('/settings/ownership', {
        state: { toast: `You're now the Owner of ${business}.` },
      });
    },
    onError: refused,
  });
  const decline = useMutation({
    mutationFn: () => api.declineTransfer(transfer.id),
    onSuccess: () => {
      setDeclining(false);
      void qc.invalidateQueries({ queryKey: ['me'] });
      onDeclined();
    },
    onError: (err) => {
      if (refused(err)) setDeclining(false);
    },
  });
  const acceptFailed =
    accept.isError &&
    !(accept.error instanceof ReauthCancelled) &&
    !incomingErrorText(accept.error, business);
  const declineFailed = decline.isError && !incomingErrorText(decline.error, business);

  return (
    <div className="ownership-accept">
      <h1 className="page-title" ref={titleRef} tabIndex={-1}>
        Become the Owner of {business}?
      </h1>
      <section className="card stack" aria-label="Ownership request">
        <p>
          {from}
          {transfer.from.name && transfer.from.email ? ` (${transfer.from.email})` : ''} wants to
          hand the business over to you. As Owner you can delete the business, transfer ownership
          and grant support access. {from} becomes an Admin.
        </p>
        <MetaGrid items={[{ label: 'Request ends', value: dateText(transfer.expiresAt) }]} />
        {acceptFailed && (
          <div className="alert alert--danger" role="alert">
            <p>We couldn&apos;t accept the request. Check your connection and try again.</p>
          </div>
        )}
        <div className="ownership-accept__actions">
          <Button
            onClick={() => accept.mutate()}
            disabled={accept.isPending || decline.isPending}
            aria-busy={accept.isPending || undefined}
          >
            {accept.isPending ? 'Accepting…' : 'Accept and become Owner'}
          </Button>
          <Button
            variant="secondary"
            onClick={() => setDeclining(true)}
            disabled={accept.isPending}
          >
            Decline
          </Button>
        </div>
      </section>
      <ConfirmDialog
        open={declining}
        onOpenChange={(o) => {
          if (!o) decline.reset();
          setDeclining(o);
        }}
        title="Decline the transfer?"
        confirmLabel="Decline"
        busy={decline.isPending}
        busyLabel="Declining…"
        onConfirm={() => decline.mutate()}
        alert={
          declineFailed && (
            <div className="alert alert--danger" role="alert">
              <p>We couldn&apos;t decline the request. Check your connection and try again.</p>
            </div>
          )
        }
      >
        <p>{from} stays the Owner.</p>
      </ConfirmDialog>
    </div>
  );
}
