import type { AnalyticsView } from '@kaki/contracts';
import { Button } from '@kaki/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CHANNEL_LABEL } from '../lib/inbox.ts';
import {
  approvalRate,
  bucketLabel,
  decidedText,
  durationText,
  editChangeText,
  percentText,
  periodText,
  PRESETS,
  presetOf,
  presetRange,
  rangeError,
  seriesLabel,
  addDays,
  type Approvals,
  type Range,
} from '../lib/insights.ts';
import { count } from '../lib/plan.ts';

/** Insights parts (SCR-APP-034; FEAT-066 ui-design). */

type View = AnalyticsView;

// ---- Range bar

/** Presets ending today plus a custom from/to; the URL holds the range (the page navigates). */
export function RangeBar({
  range,
  today,
  onChange,
}: {
  range: Range;
  today: string;
  onChange: (range: Range) => void;
}) {
  const derived = presetOf(range, today);
  const [customOpen, setCustomOpen] = useState(derived === 'custom');
  const [draft, setDraft] = useState<Range>(range);
  // The radio the person just chose, until the URL catches up (react-router navigates in a
  // transition, and a controlled radio would otherwise flick back meanwhile).
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<{ text: string; field: 'from' | 'to' } | null>(null);
  const fromRef = useRef<HTMLInputElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const groupRef = useRef<HTMLFieldSetElement>(null);
  const focusPreset = useRef(false);
  const id = useId();
  // A new range (preset, Apply, back/forward): reset the fields; a range equal to a preset
  // selects that preset and closes the custom fields.
  const key = `${range.from}:${range.to}`;
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setChosen(null);
    setDraft(range);
    setError(null);
    setCustomOpen(derived === 'custom');
  }
  const selected = chosen ?? (customOpen ? 'custom' : derived);
  // Apply closed the fields (the range was a preset): keep focus in the group, not on <body>.
  useEffect(() => {
    if (!customOpen && focusPreset.current) {
      focusPreset.current = false;
      groupRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
    }
  }, [customOpen]);

  const apply = () => {
    const text = rangeError(draft, today);
    if (text) {
      // The end date is the culprit only when it's missing or after today.
      const field = !draft.to || draft.to > today ? (draft.from ? 'to' : 'from') : 'from';
      setError({ text, field });
      (field === 'from' ? fromRef : toRef).current?.focus();
      return;
    }
    setError(null);
    if (presetOf(draft, today) !== 'custom') focusPreset.current = true;
    onChange(draft);
  };

  return (
    <div className="insights-range">
      <fieldset
        ref={groupRef}
        className="segmented insights-range__presets"
        role="radiogroup"
        aria-label="Date range"
      >
        {PRESETS.map((p) => (
          <label key={p.key} className="segmented__option">
            <input
              type="radio"
              name="insights-range"
              checked={selected === p.key}
              onChange={() => {
                setCustomOpen(false);
                setChosen(p.key);
                setError(null);
                onChange(presetRange(p.key, today));
              }}
            />
            <span>{p.label}</span>
          </label>
        ))}
        <label className="segmented__option">
          <input
            type="radio"
            name="insights-range"
            checked={selected === 'custom'}
            onChange={() => {
              setDraft(range);
              setCustomOpen(true);
            }}
          />
          <span>Custom</span>
        </label>
      </fieldset>
      {customOpen && (
        <div className="insights-custom">
          <div className="insights-custom__fields">
            <label className="field">
              <span className="field__label">From</span>
              <input
                ref={fromRef}
                className="input"
                type="date"
                value={draft.from}
                min={addDays(today, -365)}
                max={today}
                aria-invalid={error?.field === 'from' ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={(e) => setDraft({ ...draft, from: e.target.value })}
              />
            </label>
            <label className="field">
              <span className="field__label">To</span>
              <input
                ref={toRef}
                className="input"
                type="date"
                value={draft.to}
                min={addDays(today, -365)}
                max={today}
                aria-invalid={error?.field === 'to' ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={(e) => setDraft({ ...draft, to: e.target.value })}
              />
            </label>
            <Button className="kaki-btn--sm insights-custom__apply" onClick={apply}>
              Apply
            </Button>
          </div>
          {error && (
            <p className="field__error" id={`${id}-error`}>
              {error.text}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ---- Summary tiles

function Tile({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children?: React.ReactNode;
}) {
  return (
    <li className="card kpi kpi--static">
      <span className="kpi__label">{label}</span> <span className="kpi__value">{value}</span>{' '}
      {children && <span className="kpi__caption">{children}</span>}
    </li>
  );
}

const Caption = ({ children, tone }: { children: React.ReactNode; tone?: 'warning' }) => (
  <span className={tone ? `kpi__delta insights-warning` : 'kpi__delta'}>{children}</span>
);

export function SummaryTiles({ view }: { view: View }) {
  const own = view.scope === 'own';
  const staff = view.responseTimes.staff;
  const ai = view.responseTimes.ai;
  return (
    <section aria-labelledby="insights-summary-title">
      <h2 className="sr-only" id="insights-summary-title">
        Summary
      </h2>
      <ul className="kpis" data-testid="insights-tiles">
        <Tile
          label={own ? 'Conversations you replied in' : 'Conversations'}
          value={count(view.trend.total)}
        >
          <Caption>{periodText(view)}</Caption>
        </Tile>
        {view.conversion && (
          <Tile
            label="Became leads"
            value={percentText(view.conversion.withLead, view.conversion.conversations)}
          >
            <Caption>
              {count(view.conversion.withLead)} of {count(view.conversion.conversations)}
            </Caption>
          </Tile>
        )}
        {ai && (
          <Tile label="AI reply time" value={durationText(ai.medianSeconds)}>
            <Caption>Median · 90% within {durationText(ai.p90Seconds)}</Caption>
          </Tile>
        )}
        <Tile
          label={own ? 'Your reply time' : 'Staff reply time'}
          value={durationText(staff.medianSeconds)}
        >
          {staff.unanswered > 0 ? (
            <Caption tone="warning">
              After escalation · {count(staff.unanswered)} unanswered
            </Caption>
          ) : (
            <Caption>After escalation</Caption>
          )}
        </Tile>
      </ul>
    </section>
  );
}

// ---- Conversations by channel

/** One channel's buckets as bars on the shared y-scale (`max`); a zero bucket draws no bar. */
export function BarSeries({
  counts,
  max,
  label,
}: {
  counts: readonly number[];
  max: number;
  label: string;
}) {
  const n = Math.max(counts.length, 1);
  const H = 64;
  return (
    <svg
      className="bar-series"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${n * 10} ${H}`}
      preserveAspectRatio="none"
    >
      {counts.map((c, i) =>
        c > 0 && max > 0 ? (
          <rect
            key={i}
            className="bar-series__bar"
            x={i * 10}
            width={9}
            y={H - Math.max(1, (c / max) * (H - 1)) - 1}
            height={Math.max(1, (c / max) * (H - 1))}
          />
        ) : null,
      )}
      <rect className="bar-series__base" x={0} y={H - 1} width={n * 10} height={1} />
    </svg>
  );
}

export function ChannelTrend({ view }: { view: View }) {
  const { buckets, channels } = view.trend;
  const bucket = view.range.bucket;
  const max = Math.max(0, ...channels.flatMap((c) => c.counts));
  const first = buckets[0];
  const last = buckets[buckets.length - 1];
  const totals = buckets.map((_, i) => channels.reduce((s, c) => s + (c.counts[i] ?? 0), 0));
  const head = bucket === 'week' ? 'Week' : 'Day';
  return (
    <section
      className="card card--section"
      aria-labelledby="insights-trend-title"
      data-testid="insights-trend"
    >
      <h2 className="section-title" id="insights-trend-title">
        Conversations by channel
      </h2>
      <ul className="trend-rows">
        {channels.map((c) => {
          const name = CHANNEL_LABEL[c.channel];
          return (
            <li key={c.channel} className="trend-row">
              <span className="trend-row__name">
                {name} <span className="trend-row__total">{count(c.total)}</span>
              </span>
              <span className="trend-row__chart">
                <BarSeries
                  counts={c.counts}
                  max={max}
                  label={seriesLabel(name, c.total, c.counts, buckets, bucket)}
                />
                {first && last && (
                  <span className="trend-row__axis" aria-hidden="true">
                    <span>{bucketLabel(first, bucket)}</span>
                    {last !== first && <span>{bucketLabel(last, bucket)}</span>}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      <details className="insights-details">
        <summary>Show as table</summary>
        <table className="fact-table insights-table">
          <caption className="sr-only">Conversations by channel, by {head.toLowerCase()}</caption>
          <thead>
            <tr>
              <th scope="col">{head}</th>
              {channels.map((c) => (
                <th scope="col" key={c.channel} className="num">
                  {CHANNEL_LABEL[c.channel]}
                </th>
              ))}
              <th scope="col" className="num">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((b, i) => (
              <tr key={b}>
                <th scope="row">{bucketLabel(b, bucket)}</th>
                {channels.map((c) => (
                  <td key={c.channel} className="num">
                    {count(c.counts[i] ?? 0)}
                  </td>
                ))}
                <td className="num">{count(totals[i]!)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="insights-stack">
          {buckets.map((b, i) => (
            <li key={b}>
              {bucketLabel(b, bucket)} ·{' '}
              {channels
                .map((c) => `${CHANNEL_LABEL[c.channel]} ${count(c.counts[i] ?? 0)}`)
                .join(' · ')}{' '}
              · Total {count(totals[i]!)}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

// ---- Top questions and unanswered topics

export function TopQuestions({ items }: { items: NonNullable<View['topQuestions']> }) {
  const top = items[0]?.answers ?? 1;
  return (
    <section
      className="card card--section"
      aria-labelledby="insights-top-title"
      data-testid="insights-top"
    >
      <h2 className="section-title" id="insights-top-title">
        Top questions
      </h2>
      <p className="insights-help">What the assistant answered most, by the fact it used.</p>
      {items.length === 0 ? (
        <p className="insights-empty">No answers from your facts in this period.</p>
      ) : (
        <ol className="insights-list">
          {items.map((q) => (
            <li key={q.factId} className="insights-row insights-row--bar">
              <span
                className="insights-row__track"
                aria-hidden="true"
                style={{ width: `${(q.answers / top) * 100}%` }}
              />
              {q.label === 'Removed fact' ? (
                <span className="insights-row__primary">{q.label}</span>
              ) : (
                <Link className="insights-row__primary" to={`/knowledge/facts/${q.factId}`}>
                  {q.label}
                </Link>
              )}{' '}
              <span className="insights-row__count">
                {count(q.answers)} {q.answers === 1 ? 'answer' : 'answers'}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function UnansweredTopics({ data }: { data: NonNullable<View['unanswered']> }) {
  const r = data.byReason;
  return (
    <section
      className="card card--section"
      aria-labelledby="insights-gaps-title"
      data-testid="insights-unanswered"
    >
      <h2 className="section-title" id="insights-gaps-title">
        Unanswered topics
      </h2>
      {data.asks === 0 ? (
        <p className="insights-empty insights-empty--success">
          <span aria-hidden="true">✓ </span>Every question in this period was answered.
        </p>
      ) : (
        <>
          <p className="insights-help">
            {count(data.asks)} {data.asks === 1 ? 'question' : 'questions'} the assistant couldn’t
            answer · {count(r.unavailable)} not in your knowledge, {count(r.unsure)} unsure,{' '}
            {count(r.escalated)} handed to staff
          </p>
          {data.topics.length > 0 && (
            <ul className="insights-list">
              {data.topics.map((t) => (
                <li key={t.correctionId} className="insights-row">
                  <Link
                    className="insights-row__primary insights-row__quote"
                    to={`/review/corrections/${t.correctionId}`}
                  >
                    {t.question ? `“${t.question}”` : 'Question not available'}
                  </Link>{' '}
                  <span className="insights-row__end">
                    {!t.open && <span className="chip chip--success">Fixed</span>}{' '}
                    <span className="insights-row__count">
                      {count(t.asks)} {t.asks === 1 ? 'ask' : 'asks'}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {data.ungrouped > 0 && (
            <p className="insights-help">{count(data.ungrouped)} more not grouped yet.</p>
          )}
        </>
      )}
      <p className="insights-more">
        <Link to="/knowledge/coverage">Open Coverage</Link>
      </p>
    </section>
  );
}

// ---- Response times, conversion, feedback

export function ResponseTimes({ view }: { view: View }) {
  const own = view.scope === 'own';
  const { ai, staff } = view.responseTimes;
  const rows = [
    ...(ai && !own ? [{ label: 'AI reply', d: ai }] : []),
    { label: own ? 'Your reply after escalation' : 'Staff reply after escalation', d: staff },
  ];
  return (
    <section
      className="card card--section"
      aria-labelledby="insights-times-title"
      data-testid="insights-times"
    >
      <h2 className="section-title" id="insights-times-title">
        Response times
      </h2>
      <table className="fact-table insights-table">
        <caption className="sr-only">Response times</caption>
        <thead>
          <tr>
            <th scope="col">Reply</th>
            <th scope="col" className="num">
              Median
            </th>
            <th scope="col" className="num">
              90% within
            </th>
            <th scope="col" className="num">
              Count
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row">{r.label}</th>
              <td className="num">{durationText(r.d.medianSeconds)}</td>
              <td className="num">{durationText(r.d.p90Seconds)}</td>
              <td className="num">{count(r.d.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="insights-stack">
        {rows.map((r) => (
          <li key={r.label}>
            <span className="insights-row__primary">{r.label}</span>
            <br />
            Median {durationText(r.d.medianSeconds)} · 90% within {durationText(r.d.p90Seconds)} ·{' '}
            {count(r.d.count)} replies
          </li>
        ))}
      </ul>
      {staff.unanswered > 0 && (
        <p className="insights-help insights-warning">
          {count(staff.unanswered)} {staff.unanswered === 1 ? 'escalation' : 'escalations'} not
          answered yet.
        </p>
      )}
    </section>
  );
}

export function Conversion({ data }: { data: NonNullable<View['conversion']> }) {
  return (
    <section
      className="card card--section"
      aria-labelledby="insights-conv-title"
      data-testid="insights-conversion"
    >
      <h2 className="section-title" id="insights-conv-title">
        Conversion
      </h2>
      <p className="insights-figure">
        <span className="insights-figure__value">
          {percentText(data.withLead, data.conversations)}
        </span>{' '}
        of conversations became leads
      </p>
      <ul className="insights-list">
        {data.byChannel.map((c) => (
          <li key={c.channel} className="insights-row">
            <span className="insights-row__primary">{CHANNEL_LABEL[c.channel]}</span>{' '}
            <span className="insights-row__end">
              <span className="insights-row__meta">
                {count(c.withLead)} of {count(c.conversations)}
              </span>{' '}
              <span className="insights-row__count">
                {percentText(c.withLead, c.conversations)}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <p className="insights-more">
        <Link to="/leads">Open Leads</Link>
      </p>
    </section>
  );
}

export function Feedback({ data }: { data: NonNullable<View['feedback']> }) {
  return (
    <section
      className="card card--section"
      aria-labelledby="insights-feedback-title"
      data-testid="insights-feedback"
    >
      <h2 className="section-title" id="insights-feedback-title">
        Visitor feedback
      </h2>
      <p>
        {count(data.thumbsDown)} thumbs down in {count(data.conversations)}{' '}
        {data.conversations === 1 ? 'conversation' : 'conversations'}
      </p>
      <p className="insights-more">
        <Link to="/review/corrections">Review feedback</Link>
      </p>
      <div className="alert alert--info insights-note">
        <p>
          Visitors can’t give thumbs up or ratings yet. They’ll show here when the chat widget asks
          for them.
        </p>
      </div>
    </section>
  );
}

// ---- Approvals

export function ApprovalStats({ data, own }: { data: Approvals; own: boolean }) {
  const rate = approvalRate(data);
  return (
    <section
      className="card card--section"
      aria-labelledby="insights-appr-title"
      data-testid="insights-approvals"
    >
      <h2 className="section-title" id="insights-appr-title">
        {own ? 'Your approval decisions' : 'Approvals'}
      </h2>
      {data.created === 0 ? (
        <p className="insights-empty">No approval requests in this period.</p>
      ) : (
        <>
          <ul className="kpis insights-approval-tiles">
            <Tile label="Average time to decide" value={durationText(data.meanDecideSeconds)}>
              <Caption>Median {durationText(data.medianDecideSeconds)}</Caption>
            </Tile>
            <Tile label="Approval rate" value={rate.text}>
              <Caption>
                {count(rate.approved)} of {count(rate.decided)} decided
              </Caption>
            </Tile>
            <Tile label="Requests" value={count(data.created)}>
              <Caption>
                {count(data.pending)} pending · {count(data.expired)} expired
                {data.undeliverable > 0 && ` · ${count(data.undeliverable)} undeliverable`}
              </Caption>
            </Tile>
          </ul>
          <h3 className="insights-subtitle">What staff changed when editing</h3>
          {data.editChanges.length === 0 ? (
            <p className="insights-empty">No edited approvals in this period.</p>
          ) : (
            <ul className="insights-list">
              {data.editChanges.map((c) => (
                <li key={c.change} className="insights-row">
                  <span className="insights-row__primary">{editChangeText(c.change)}</span>{' '}
                  <span className="insights-row__count">
                    {count(c.count)} {c.count === 1 ? 'edit' : 'edits'}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {data.latestReasons.length > 0 && (
            <>
              <h3 className="insights-subtitle">Latest reasons</h3>
              <ul className="insights-list">
                {data.latestReasons.map((r, i) => (
                  <li key={i} className="insights-row insights-row--reason">
                    {r.status === 'rejected' ? (
                      <span className="chip chip--danger">Rejected</span>
                    ) : (
                      <span className="chip chip--info">Edited</span>
                    )}{' '}
                    <span className="insights-row__reason">{r.reason}</span>{' '}
                    <span className="insights-row__meta">{decidedText(r.decidedAt)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

// ---- Loading

/** Skeleton tiles and cards; no aria-label on the skeleton divs. */
export function InsightsSkeleton({ tiles }: { tiles: number }) {
  return (
    <div className="insights-figures" aria-busy="true">
      <ul className="kpis">
        {Array.from({ length: tiles }, (_, i) => (
          <li key={i} className="card kpi kpi--skeleton">
            <div className="skeleton-line" />
            <div className="skeleton-line kpi__value-skeleton" />
          </li>
        ))}
      </ul>
      <div className="card card--section skeleton-list" />
      <div className="insights-grid">
        <div className="card card--section skeleton-list" />
        <div className="card card--section skeleton-list" />
      </div>
    </div>
  );
}
