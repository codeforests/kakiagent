import { Button, ErrorState } from '@kaki/ui';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../lib/api.ts';
import { useToast } from '../lib/form.ts';
import { updatedText, useHome } from '../lib/home.ts';
import { finishedCount, stepByKey, stepNumber, STEPS, useProgress } from '../lib/onboarding.ts';
import { HomeSkeleton, KbHealth, KpiTiles, NeedsYou, UsageCard } from './home-parts.tsx';

/** Home (SCR-APP-013; DSH-01, DSH-08; FEAT-065 ui-design). */
export function HomePage() {
  // "Setup saved…" from the wizard's Save and exit (FEAT-035).
  const [toast] = useToast();
  const home = useHome();
  return (
    <>
      <div className="home-head">
        <h1 className="page-title">Home</h1>
        {home.data && (
          <p className="home-head__updated" data-testid="home-updated">
            {updatedText(home.data.generatedAt)}
          </p>
        )}
      </div>
      <IncomingTransferNotice />
      <ContinueSetup />
      <HomeDashboard home={home} />
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

function HomeDashboard({ home }: { home: ReturnType<typeof useHome> }) {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const manager = me.data?.role === 'owner' || me.data?.role === 'admin';
  // A failed background refetch keeps the last data (it goes stale visibly via "Updated").
  if (home.data) {
    const view = home.data;
    const side = view.kbHealth !== null || manager;
    return (
      <div className="home-dashboard">
        <KpiTiles view={view} />
        <div className={side ? 'home-grid' : 'home-grid home-grid--single'}>
          <NeedsYou view={view} />
          {side && (
            <div className="home-side">
              {view.kbHealth && <KbHealth kb={view.kbHealth} />}
              {manager && <UsageCard />}
            </div>
          )}
        </div>
      </div>
    );
  }
  if (home.isError)
    return (
      <ErrorState
        title="Couldn’t load your dashboard."
        action={
          <Button variant="secondary" onClick={() => void home.refetch()}>
            Try again
          </Button>
        }
      />
    );
  return <HomeSkeleton tiles={me.data?.role === 'agent' ? 3 : 5} />;
}

/** FEAT-010: a pending ownership transfer to me (`/me.incomingTransfer`); not dismissible. */
function IncomingTransferNotice() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const incoming = me.data?.incomingTransfer;
  const tenantId = me.data?.tenant?.id;
  if (!incoming || !tenantId) return null;
  return (
    <div className="alert alert--info" data-testid="incoming-transfer">
      <p>
        {incoming.fromName || 'The Owner'} wants to make you the Owner of this business.{' '}
        <Link to={`/ownership/accept?workspace=${encodeURIComponent(tenantId)}`}>
          Review<span className="sr-only"> the ownership request</span>
        </Link>
      </p>
    </div>
  );
}

/** FEAT-035: "Continue setup" until the first go-live, for the Owner and Admins only. */
function ContinueSetup() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const role = me.data?.role;
  const progress = useProgress({ enabled: role === 'owner' || role === 'admin' });
  // Loading or failed: no card.
  if (!progress.data || progress.data.firstLiveAt) return null;
  const step = stepByKey(progress.data.currentStep);
  const finished = finishedCount(progress.data);
  return (
    <section className="card setup-card" aria-labelledby="continue-setup">
      <h2 className="setup-card__title" id="continue-setup">
        Finish setting up your assistant
      </h2>
      <p>
        Step {stepNumber(step.key)} of {STEPS.length}: {step.title}. {finished} of {STEPS.length}{' '}
        steps finished.
      </p>
      <div
        className="progress"
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={STEPS.length}
        aria-valuenow={finished}
        aria-valuetext={`${finished} of ${STEPS.length} steps finished`}
      >
        <div className="progress__bar" style={{ width: `${(finished / STEPS.length) * 100}%` }} />
      </div>
      <div>
        <Button asChild>
          <Link to={step.path}>Continue setup</Link>
        </Button>
      </div>
    </section>
  );
}
