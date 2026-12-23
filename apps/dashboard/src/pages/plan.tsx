import type { DowngradePreview, PlanTier, PlanView } from '@kaki/contracts';
import { Button, ConfirmDialog, EmptyState, ErrorState, Meter, MetaGrid } from '@kaki/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../lib/api.ts';
import { useToast } from '../lib/form.ts';
import {
  channelName,
  COMPARE_ROWS,
  count,
  dateText,
  DOWNGRADE_KEY,
  isFileKind,
  keepTotals,
  overLimitOf,
  overOf,
  overText,
  periodText,
  PLAN_KEY,
  PLAN_TIER_ORDER,
  planErrorText,
  sourceKindName,
  TIER_NAME,
  totalsText,
  useDowngrade,
  usePlan,
} from '../lib/plan.ts';

type Toast = (text: string) => void;

function Breadcrumb() {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="email-breadcrumb">
        <li>
          <Link to="/settings">Settings</Link>
        </li>
        <li aria-current="page">Plan and usage</li>
      </ol>
    </nav>
  );
}

/**
 * `/settings/plan`: SCR-APP-046 Plan and usage (DSH-04, DSH-07, DSH-08; FEAT-067 ui-design),
 * Owner and Admin. The pending plan change (the Owner chooses what stays on), the plan, usage
 * meters, what each plan includes, and paused sources and channels with Resume.
 */
export function PlanPage() {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const manager = me.data ? me.data.role === 'owner' || me.data.role === 'admin' : undefined;
  const view = usePlan(manager === true);
  const [toast, setToast] = useToast();
  const forbidden =
    manager === false || (view.error instanceof ApiError && view.error.status === 403);

  const header = (
    <>
      <Breadcrumb />
      <div className="page-header">
        <div className="page-header__text">
          <h1 className="page-title">Plan and usage</h1>
        </div>
      </div>
    </>
  );

  if (forbidden)
    return (
      <div className="plan-page">
        {header}
        <EmptyState title="You don't have access to this page">
          Ask your Owner or an Admin about the plan.
        </EmptyState>
      </div>
    );

  return (
    <div className="plan-page">
      {header}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {view.isPending ? (
        ['Your plan', 'Usage'].map((t) => (
          <section className="card card--section stack" key={t} aria-busy="true">
            <h2 className="section-title">{t}</h2>
            <div className="stack">
              <div className="skeleton-line" />
              <div className="skeleton-line" />
            </div>
          </section>
        ))
      ) : view.isError ? (
        <section className="card stack">
          <ErrorState
            title="Couldn't load your plan"
            action={
              <Button variant="secondary" onClick={() => void view.refetch()}>
                Try again
              </Button>
            }
          />
        </section>
      ) : (
        <>
          {view.data.pending && <PendingCard view={view.data} onToast={setToast} />}
          <YourPlanCard view={view.data} />
          <UsageCard view={view.data} />
          <CompareCard current={view.data.plan} />
          {(view.data.paused.sources.length > 0 || view.data.paused.channels.length > 0) && (
            <PausedCard view={view.data} onToast={setToast} />
          )}
        </>
      )}
    </div>
  );
}

function YourPlanCard({ view }: { view: PlanView }) {
  const trial = view.state === 'trial' || view.state === 'trial_ended';
  return (
    <section className="card card--section stack" aria-labelledby="plan-card-title">
      <h2 className="section-title" id="plan-card-title">
        Your plan
      </h2>
      <MetaGrid
        className="plan-meta"
        items={[
          {
            label: 'Plan',
            testId: 'plan-tier',
            value: (
              <>
                {TIER_NAME[view.plan]}
                {view.state === 'trial' && <span className="chip chip--info">Trial</span>}
                {view.state === 'trial_ended' && (
                  <span className="chip chip--warning">Trial ended</span>
                )}
              </>
            ),
          },
          ...(trial && view.trialEndsAt
            ? [
                {
                  label: view.state === 'trial' ? 'Trial ends' : 'Trial ended',
                  value: dateText(view.trialEndsAt),
                },
              ]
            : []),
          { label: 'Seats', value: 'Unlimited' },
        ]}
      />
      <p>
        To change your plan, ask us
        {view.contact ? (
          <>
            {' '}
            at <a href={`mailto:${view.contact}`}>{view.contact}</a>
          </>
        ) : null}
        .
      </p>
    </section>
  );
}

function UsageCard({ view }: { view: PlanView }) {
  const u = view.usage;
  return (
    <section className="card card--section stack" aria-labelledby="usage-card-title">
      <h2 className="section-title" id="usage-card-title">
        Usage
      </h2>
      <div className="plan-meters" data-testid="plan-meters">
        <Meter
          showLabel
          label="Conversations this month"
          used={u.conversations.used}
          limit={u.conversations.limit}
          unit="conversations"
          fairUse
          caption={`Since ${periodText(view.periodStart)}. Over fair use we may contact you; replies never stop.`}
        />
        <Meter
          showLabel
          label="Website pages"
          used={u.pages.used}
          limit={u.pages.limit}
          unit="pages"
        />
        <Meter
          showLabel
          label="Files"
          used={u.files.used}
          limit={u.files.limit}
          unit="files"
          caption="Files, spreadsheets and chat exports"
        />
        <Meter
          showLabel
          label="Other channels"
          used={u.channels.used}
          limit={u.channels.limit}
          unit="channels"
          caption="Your website chat is always included"
        />
      </div>
    </section>
  );
}

function Cell({ value }: { value: string | boolean }) {
  if (typeof value === 'string') return <>{value}</>;
  return (
    <>
      <span aria-hidden="true">{value ? '✓' : '—'}</span>
      <span className="sr-only">{value ? 'Included' : 'Not included'}</span>
    </>
  );
}

function CompareCard({ current }: { current: PlanTier }) {
  const yours = <span className="chip chip--accent">Your plan</span>;
  return (
    <section className="card card--section stack" aria-labelledby="compare-title">
      <h2 className="section-title" id="compare-title">
        What each plan includes
      </h2>
      <table className="fact-table plan-compare__table" aria-labelledby="compare-title">
        <thead>
          <tr>
            <td />
            {PLAN_TIER_ORDER.map((t) => (
              <th scope="col" key={t}>
                {TIER_NAME[t]} {t === current && yours}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {COMPARE_ROWS.map((r) => (
            <tr key={r.label}>
              <th scope="row">{r.label}</th>
              {PLAN_TIER_ORDER.map((t) => (
                <td key={t}>
                  <Cell value={r.cell(t)} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="plan-compare__list">
        {PLAN_TIER_ORDER.map((t) => (
          <div className="plan-compare__plan" key={t}>
            <h3 className="subsection-title">
              {TIER_NAME[t]} {t === current && yours}
            </h3>
            <dl>
              {COMPARE_ROWS.map((r) => (
                <div key={r.label}>
                  <dt>{r.label}</dt>
                  <dd>
                    <Cell value={r.cell(t)} />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Card 4: the pending plan change; the Owner chooses what stays on, an Admin reads it. */
function PendingCard({ view, onToast }: { view: PlanView; onToast: Toast }) {
  const pending = view.pending!;
  const preview = useDowngrade(true);
  // Outlives the chooser's remount on refetch, so the "updated by someone else" alert stays.
  const [stale, setStale] = useState(false);
  const to = TIER_NAME[pending.to];
  const date = dateText(pending.effectiveAt);
  return (
    <section className="card card--section stack" aria-labelledby="pending-title">
      <h2 className="section-title" id="pending-title">
        Plan change on {date}
      </h2>
      <div className="alert alert--warning">
        <p className="alert__title">
          Your plan changes to {to} on {date}.
        </p>
        <p>
          Choose what stays on. Anything you don't keep is paused, not deleted, and you can resume
          it if your plan allows.
        </p>
      </div>
      {preview.isPending ? (
        <div className="stack" aria-busy="true">
          <div className="skeleton-line" />
          <div className="skeleton-line" />
        </div>
      ) : preview.isError ? (
        <ErrorState
          title="Couldn't load what stays on"
          action={
            <Button variant="secondary" onClick={() => void preview.refetch()}>
              Try again
            </Button>
          }
        />
      ) : view.canChoose ? (
        // A new preview from the server (saved, refetched) remounts it with the saved boxes.
        <Chooser
          key={preview.dataUpdatedAt}
          view={view}
          preview={preview.data}
          onToast={onToast}
          stale={stale}
          onStale={setStale}
        />
      ) : (
        <ReadOnlyChoice preview={preview.data} />
      )}
      <p className="field__help">
        {pending.chosenAt
          ? `Saved by ${pending.chosenBy?.name ?? 'a former member'} on ${dateText(pending.chosenAt)}.`
          : 'If nothing is chosen, the oldest sources and longest-live channels stay on.'}
      </p>
    </section>
  );
}

function sourceMeta(s: DowngradePreview['sources'][number]) {
  const size = isFileKind(s.kind) ? '' : ` · ${count(s.pages)} pages`;
  return `${sourceKindName(s.kind)}${size} · ${count(s.factsCount)} facts`;
}

const stateText = (state: 'live' | 'offline') => (state === 'live' ? 'Live' : 'Offline');

function ReadOnlyChoice({ preview }: { preview: DowngradePreview }) {
  const chip = (keep: boolean) =>
    keep ? (
      <span className="chip chip--success">Stays on</span>
    ) : (
      <span className="chip chip--warning">Pauses</span>
    );
  return (
    <div className="stack">
      <p>Only the Owner can change what stays on.</p>
      <h3 className="subsection-title">Knowledge sources</h3>
      <ul className="keep-list">
        {preview.sources.map((s) => (
          <li className="keep-row" key={s.id}>
            <span className="keep-row__name">{s.name}</span>
            <span className="keep-row__meta">{sourceMeta(s)}</span>
            {chip(s.keep)}
          </li>
        ))}
      </ul>
      {preview.channels.length > 0 && (
        <>
          <h3 className="subsection-title">Channels</h3>
          <ul className="keep-list">
            {preview.channels.map((c) => (
              <li className="keep-row" key={c.id}>
                <span className="keep-row__name">{channelName(c.kind)}</span>
                <span className="keep-row__meta">{stateText(c.state)}</span>
                {chip(c.keep || c.state === 'offline')}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

const idsOf = (rows: { id: string; keep: boolean }[]) =>
  new Set(rows.filter((r) => r.keep).map((r) => r.id));
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((x) => b.has(x));

function Chooser({
  view,
  preview,
  onToast,
  stale,
  onStale: setStale,
}: {
  view: PlanView;
  preview: DowngradePreview;
  onToast: Toast;
  stale: boolean;
  onStale: (stale: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const pending = view.pending!;
  const to = TIER_NAME[pending.to];
  const date = dateText(pending.effectiveAt);
  const [sources, setSources] = useState(() => idsOf(preview.sources));
  const [channels, setChannels] = useState(() => idsOf(preview.channels));
  const [serverOver, setServerOver] = useState<ReturnType<typeof overLimitOf>>(null);
  const [confirming, setConfirming] = useState(false);
  const totalsId = useId();

  const totals = keepTotals(preview, sources, channels);
  const over = overOf(totals, preview.limits) ?? serverOver;
  const dirty =
    !sameSet(sources, idsOf(preview.sources)) || !sameSet(channels, idsOf(preview.channels));
  const pausing = {
    sources: preview.sources.filter((s) => !sources.has(s.id)).length,
    channels: preview.channels.filter((c) => c.state === 'live' && !channels.has(c.id)).length,
  };

  const onFailure = (err: unknown) => {
    const o = overLimitOf(err);
    if (o) return setServerOver(o);
    if (err instanceof ApiError && err.code === 'state_changed') {
      setStale(true);
      void queryClient.invalidateQueries({ queryKey: PLAN_KEY });
      void queryClient.invalidateQueries({ queryKey: DOWNGRADE_KEY });
    }
  };
  const body = (version: number) => ({
    keepSourceIds: [...sources],
    keepChannelIds: [...channels],
    version,
  });

  const save = useMutation({
    mutationFn: () => api.saveDowngradeChoice(body(pending.version)),
    onSuccess: async (next) => {
      queryClient.setQueryData(DOWNGRADE_KEY, next);
      await queryClient.invalidateQueries({ queryKey: PLAN_KEY });
      onToast(`Choice saved. It applies on ${date}.`);
    },
    onError: onFailure,
  });

  const apply = useMutation({
    mutationFn: async () => {
      let version = pending.version;
      if (dirty) {
        await api.saveDowngradeChoice(body(version));
        version = (await api.plan()).pending?.version ?? version;
      }
      return api.applyDowngrade(version);
    },
    onSuccess: async (next) => {
      setConfirming(false);
      queryClient.setQueryData(PLAN_KEY, next);
      onToast(`You're now on ${to}.`);
      await Promise.all(
        [DOWNGRADE_KEY, ['me'], ['sources'], ['channels']].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    },
    onError: (err) => {
      setConfirming(false);
      onFailure(err);
    },
  });

  const toggle = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    setServerOver(null);
    return next;
  };
  const failed = save.error ?? apply.error;
  const otherFailure =
    failed &&
    !overLimitOf(failed) &&
    !(failed instanceof ApiError && failed.code === 'state_changed');

  return (
    <div className="stack">
      {stale && (
        <div className="alert alert--danger" role="alert">
          <p>The plan change was updated by someone else. Check the choice again.</p>
        </div>
      )}
      {otherFailure && (
        <div className="alert alert--danger" role="alert">
          <p>{planErrorText(failed)}</p>
        </div>
      )}
      <fieldset className="keep-fieldset">
        <legend className="subsection-title">Knowledge sources</legend>
        <ul className="keep-list">
          {preview.sources.map((s) => (
            <li className="keep-row" key={s.id}>
              <label className="checkbox keep-row__check">
                <input
                  type="checkbox"
                  checked={sources.has(s.id)}
                  aria-describedby={`keep-${s.id}`}
                  onChange={(e) => setSources((cur) => toggle(cur, s.id, e.target.checked))}
                />
                <span className="keep-row__name">{s.name}</span>
              </label>
              <span className="keep-row__meta" id={`keep-${s.id}`}>
                {sourceMeta(s)}
              </span>
            </li>
          ))}
        </ul>
      </fieldset>
      {preview.channels.length > 0 && (
        <fieldset className="keep-fieldset">
          <legend className="subsection-title">Channels</legend>
          <ul className="keep-list">
            {preview.channels.map((c) => (
              <li className="keep-row" key={c.id}>
                <label className="checkbox keep-row__check">
                  <input
                    type="checkbox"
                    checked={channels.has(c.id)}
                    aria-describedby={`keep-${c.id}`}
                    onChange={(e) => setChannels((cur) => toggle(cur, c.id, e.target.checked))}
                  />
                  <span className="keep-row__name">{channelName(c.kind)}</span>
                </label>
                <span className="keep-row__meta" id={`keep-${c.id}`}>
                  <span
                    className={`chip ${c.state === 'live' ? 'chip--success' : 'chip--neutral'}`}
                  >
                    {stateText(c.state)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <p
        className={over ? 'keep-totals keep-totals--over' : 'keep-totals'}
        role="status"
        id={totalsId}
        data-testid="keep-totals"
      >
        {over ? overText(over) : totalsText(totals, preview.limits)}
      </p>
      <div className="form-actions keep-actions">
        <Button
          variant="secondary"
          disabled={Boolean(over) || save.isPending || apply.isPending}
          aria-describedby={over ? totalsId : undefined}
          aria-busy={save.isPending || undefined}
          onClick={() => {
            setStale(false);
            apply.reset();
            save.mutate();
          }}
        >
          {save.isPending ? 'Saving…' : 'Save choice'}
        </Button>
        <Button
          disabled={Boolean(over) || save.isPending}
          aria-describedby={over ? totalsId : undefined}
          onClick={() => {
            setStale(false);
            save.reset();
            apply.reset();
            setConfirming(true);
          }}
        >
          Apply now…
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open) setConfirming(false);
        }}
        title={`Change to ${to} now?`}
        confirmLabel="Apply now"
        busy={apply.isPending}
        busyLabel="Applying…"
        onConfirm={() => apply.mutate()}
      >
        <p>
          {pausing.sources} {pausing.sources === 1 ? 'source' : 'sources'} and {pausing.channels}{' '}
          {pausing.channels === 1 ? 'channel' : 'channels'} will pause. Nothing is deleted.
        </p>
      </ConfirmDialog>
    </div>
  );
}

/** Whether resuming a paused item fits the current plan. */
function hasRoom(view: PlanView, kind: 'source' | 'channel', s?: { kind: string; pages: number }) {
  const room = (m: 'pages' | 'files' | 'channels', n: number) => {
    const { used, limit } = view.usage[m];
    return limit === null || used + n <= limit;
  };
  if (kind === 'channel') return room('channels', 1);
  return isFileKind(s!.kind) ? room('files', 1) : room('pages', s!.pages);
}

/** Card 5: paused sources and channels; the Owner resumes them when the plan has room. */
function PausedCard({ view, onToast }: { view: PlanView; onToast: Toast }) {
  const queryClient = useQueryClient();
  const noRoomId = useId();
  const resume = useMutation({
    mutationFn: (v: { kind: 'source' | 'channel'; id: string; name: string }) =>
      api.resumePaused(v.kind, v.id),
    onSuccess: async (next, v) => {
      queryClient.setQueryData(PLAN_KEY, next);
      onToast(
        v.kind === 'channel'
          ? `${v.name} resumed. Go live from Channels when you're ready.`
          : `${v.name} resumed.`,
      );
      await Promise.all(
        [['sources'], ['channels']].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
    },
  });
  const rows = [
    ...view.paused.sources.map((s) => ({
      kind: 'source' as const,
      id: s.id,
      name: s.name,
      pausedAt: s.pausedAt,
      room: hasRoom(view, 'source', s),
    })),
    ...view.paused.channels.map((c) => ({
      kind: 'channel' as const,
      id: c.id,
      name: channelName(c.kind),
      pausedAt: c.pausedAt,
      room: hasRoom(view, 'channel'),
    })),
  ];
  return (
    <section className="card card--section stack" aria-labelledby="paused-title">
      <h2 className="section-title" id="paused-title">
        Paused
      </h2>
      {resume.isError && (
        <div className="alert alert--danger" role="alert">
          <p>{planErrorText(resume.error)}</p>
        </div>
      )}
      <ul className="keep-list" data-testid="paused-list">
        {rows.map((r) => (
          <li className="keep-row" key={r.id}>
            <span className="keep-row__name">{r.name}</span>
            <span className="keep-row__meta">Paused on {dateText(r.pausedAt)}</span>
            {r.kind === 'channel' && (
              <Link className="keep-row__link" to="/settings/channels">
                Channels
              </Link>
            )}
            {view.canChoose && (
              <Button
                variant="secondary"
                disabled={!r.room || resume.isPending}
                aria-describedby={r.room ? undefined : noRoomId}
                aria-label={`Resume ${r.name}`}
                onClick={() => resume.mutate(r)}
              >
                Resume
              </Button>
            )}
          </li>
        ))}
      </ul>
      {view.canChoose && rows.some((r) => !r.room) && (
        <p className="field__help" id={noRoomId}>
          Your plan has no room. Pause or delete something, or ask us to change your plan.
        </p>
      )}
    </section>
  );
}
