import type { HomeView } from '@kaki/contracts';
import { Button, EmptyState, Meter } from '@kaki/ui';
import { Link } from 'react-router';
import { useNow } from '../lib/approvals.ts';
import {
  deltaOf,
  kpiLinks,
  needsYouText,
  rateDelta,
  rateOf,
  reviewRows,
  type Delta,
} from '../lib/home.ts';
import { count, usePlan } from '../lib/plan.ts';

/** Home parts (SCR-APP-013; FEAT-065 ui-design). */

type Kpis = HomeView['kpis'];

function DeltaLine({ delta }: { delta: Delta }) {
  return (
    <span className={`kpi__delta kpi__delta--${delta.tone}`}>
      {delta.arrow && (
        <>
          <span aria-hidden="true">{delta.arrow === 'up' ? '↑' : '↓'} </span>
          <span className="sr-only">{delta.arrow === 'up' ? 'Up' : 'Down'} </span>
        </>
      )}
      {delta.text}
    </span>
  );
}

function Tile({
  label,
  value,
  to,
  children,
}: {
  label: string;
  value: string;
  to: string;
  children: React.ReactNode;
}) {
  return (
    <li>
      <Link className="card kpi" to={to}>
        <span className="kpi__label">{label}</span> <span className="kpi__value">{value}</span>{' '}
        <span className="kpi__caption">{children}</span>
      </Link>
    </li>
  );
}

const NO_DATA = <span className="kpi__delta">No conversations yet</span>;

/** Five tiles (business) or the Agent's own two or three (D3). */
export function KpiTiles({ view }: { view: HomeView }) {
  const k: Kpis = view.kpis;
  const own = view.scope === 'own';
  const empty = k.conversations.value === 0 && k.conversations.previous === 0;
  const caption = (d: Delta) => (empty ? NO_DATA : <DeltaLine delta={d} />);
  const rate = k.aiResolution ? rateOf(k.aiResolution) : null;
  const rateChange = k.aiResolution ? rateDelta(k.aiResolution) : null;
  return (
    <section className="home-kpis" aria-labelledby="kpi-title">
      <h2 className="sr-only" id="kpi-title">
        {own ? 'Your last 7 days' : 'Last 7 days'}
      </h2>
      <ul className="kpis" data-testid="kpi-tiles">
        <Tile
          label={own ? 'Conversations you replied in' : 'Conversations'}
          value={count(k.conversations.value)}
          to={kpiLinks.conversations}
        >
          {caption(deltaOf(k.conversations.value, k.conversations.previous, 'up'))}
        </Tile>
        {k.aiResolution && (
          <Tile
            label="Answered by AI"
            value={rate === null ? '—' : `${rate}%`}
            to={kpiLinks.aiResolution}
          >
            {rate === null ? (
              <span className="kpi__delta">No closed conversations yet</span>
            ) : rateChange ? (
              <DeltaLine delta={rateChange} />
            ) : (
              <span className="kpi__delta">
                Of {count(k.aiResolution.closed)} closed conversations
              </span>
            )}
          </Tile>
        )}
        <Tile
          label={own ? 'Escalations to you' : 'Escalations'}
          value={count(k.escalations.value)}
          to={kpiLinks.escalations}
        >
          {caption(deltaOf(k.escalations.value, k.escalations.previous, 'down'))}
        </Tile>
        {k.leads && (
          <Tile label="New leads" value={count(k.leads.value)} to={kpiLinks.leads}>
            {k.leads.afterHours ? (
              <span className="chip chip--warning kpi__chip">
                <span aria-hidden="true">☾ </span>
                {count(k.leads.afterHours)} after hours
              </span>
            ) : null}{' '}
            {caption(deltaOf(k.leads.value, k.leads.previous, 'up'))}
          </Tile>
        )}
        {k.pendingApprovals && (
          <Tile
            label="Pending approvals"
            value={count(k.pendingApprovals.value)}
            to={kpiLinks.pendingApprovals}
          >
            {k.pendingApprovals.overdue > 0 ? (
              <span className="kpi__delta kpi__delta--danger">
                {count(k.pendingApprovals.overdue)} past deadline
              </span>
            ) : (
              <span className="kpi__delta">None past deadline</span>
            )}
          </Tile>
        )}
      </ul>
    </section>
  );
}

/** Escalations, approvals and review counts that wait on a person (D5). */
export function NeedsYou({ view }: { view: HomeView }) {
  const now = useNow();
  const rows = view.needsYou.items.map((item) => needsYouText(item, now));
  const review = reviewRows(view.kbHealth);
  const shown = (kind: 'escalation' | 'approval') =>
    view.needsYou.items.filter((i) => i.kind === kind).length;
  const moreEsc = view.needsYou.escalations > shown('escalation');
  const moreAppr = view.needsYou.approvals > shown('approval');
  const total = view.needsYou.escalations + view.needsYou.approvals + reviewTotal(view);
  return (
    <section className="card home-card" aria-labelledby="needs-you-title" data-testid="needs-you">
      <h2 className="section-title" id="needs-you-title">
        Needs you{' '}
        {total > 0 && <span className="count-pill count-pill--neutral">{count(total)}</span>}
      </h2>
      {rows.length === 0 && review.length === 0 ? (
        <EmptyState
          title="Nothing needs you right now"
          action={
            <Button asChild variant="secondary">
              <Link to="/inbox">Open the inbox</Link>
            </Button>
          }
        >
          Escalations, approvals and facts to review show up here.
        </EmptyState>
      ) : (
        <>
          <ul className="home-list">
            {rows.map((r) => (
              <li key={r.key}>
                <Link className="home-row" to={r.href}>
                  <span className="home-row__text">
                    <span className="home-row__primary">{r.primary}</span>{' '}
                    <span
                      className={`home-row__meta${r.metaDanger ? ' home-row__meta--danger' : ''}`}
                    >
                      {r.meta}
                    </span>
                  </span>
                  {r.chips.length > 0 && (
                    <span className="home-row__chips">
                      {r.chips.map((c) => (
                        <span key={c.text}>
                          {' '}
                          <span className={`chip chip--${c.tone}`}>{c.text}</span>
                        </span>
                      ))}
                    </span>
                  )}
                </Link>
              </li>
            ))}
            {review.map((r) => (
              <li key={r.href}>
                <Link className="home-row" to={r.href}>
                  <span className="home-row__primary">{r.text}</span>
                </Link>
              </li>
            ))}
          </ul>
          {(moreEsc || moreAppr) && (
            <p className="home-card__more">
              {moreEsc && (
                <Link to="/inbox?view=escalated">
                  View all {count(view.needsYou.escalations)} escalations
                </Link>
              )}
              {moreAppr && (
                <Link to="/approvals">View all {count(view.needsYou.approvals)} approvals</Link>
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}

const reviewTotal = (view: HomeView) =>
  view.kbHealth
    ? view.kbHealth.needsReview + view.kbHealth.conflicts + view.kbHealth.openCorrections
    : 0;

const KB_ROWS: { key: keyof NonNullable<HomeView['kbHealth']>; label: string; to: string }[] = [
  { key: 'needsReview', label: 'Facts needing review', to: '/review' },
  { key: 'conflicts', label: 'Conflicts', to: '/review/conflicts' },
  { key: 'overdueFacts', label: 'Overdue for review', to: '/review/corrections?source=stale' },
  { key: 'openCorrections', label: 'Open corrections', to: '/review/corrections' },
];

/** KB-17, KB-18 counts (Owner/Admin). */
export function KbHealth({ kb }: { kb: NonNullable<HomeView['kbHealth']> }) {
  const clean = KB_ROWS.every((r) => kb[r.key] === 0);
  return (
    <section className="card home-card" aria-labelledby="kb-health-title" data-testid="kb-health">
      <h2 className="section-title" id="kb-health-title">
        Knowledge health
      </h2>
      {clean && <p className="home-card__note">Everything is checked and up to date.</p>}
      <ul className="home-list">
        {KB_ROWS.map((r) => (
          <li key={r.key}>
            <Link className="home-row home-row--count" to={r.to}>
              <span className="home-row__primary">{r.label}</span>{' '}
              {kb[r.key] > 0 ? (
                <span className="chip chip--warning home-count">{count(kb[r.key])}</span>
              ) : (
                <span className="home-count home-count--zero">
                  <span aria-hidden="true">✓ </span>0
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** DSH-08 on Home: the same figures as Plan and usage (D9). */
export function UsageCard() {
  const plan = usePlan();
  return (
    <section className="card home-card" aria-labelledby="home-usage-title" data-testid="home-usage">
      <h2 className="section-title" id="home-usage-title">
        Usage this month
      </h2>
      {plan.isPending ? (
        <div className="home-meters">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton-line home-skeleton__meter" />
          ))}
        </div>
      ) : plan.isError ? (
        <div className="alert alert--danger">
          <p>Couldn&rsquo;t load usage.</p>
          <Button variant="secondary" onClick={() => void plan.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="home-meters">
          <Meter
            showLabel
            label="Conversations"
            used={plan.data.usage.conversations.used}
            limit={plan.data.usage.conversations.limit}
            unit="conversations"
            fairUse
          />
          <Meter
            showLabel
            label="Website pages"
            used={plan.data.usage.pages.used}
            limit={plan.data.usage.pages.limit}
            unit="pages"
          />
          <Meter
            showLabel
            label="Files"
            used={plan.data.usage.files.used}
            limit={plan.data.usage.files.limit}
            unit="files"
          />
          <Meter
            showLabel
            label="Channels"
            used={plan.data.usage.channels.used}
            limit={plan.data.usage.channels.limit}
            unit="channels"
          />
        </div>
      )}
      <p className="home-card__more">
        <Link to="/settings/plan">See plan and usage</Link>
      </p>
    </section>
  );
}

/** First load: tiles and two cards; no aria-label on the skeleton divs. */
export function HomeSkeleton({ tiles }: { tiles: number }) {
  return (
    <div className="home-dashboard" aria-busy="true">
      <ul className="kpis">
        {Array.from({ length: tiles }, (_, i) => (
          <li key={i} className="card kpi kpi--skeleton">
            <div className="skeleton-line" />
            <div className="skeleton-line kpi__value-skeleton" />
          </li>
        ))}
      </ul>
      <div className="home-grid">
        <div className="card home-card skeleton-list" />
        <div className="card home-card skeleton-list" />
      </div>
    </div>
  );
}
