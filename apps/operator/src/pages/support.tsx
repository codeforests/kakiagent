import type {
  ConversationChannel,
  FactStatus,
  FactType,
  InboxView,
  SupportSession,
  ThreadMessage,
} from '@kaki/contracts';
import { Button, EmptyState, ErrorState } from '@kaki/ui';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, Outlet, useLocation, useParams, useSearchParams } from 'react-router';
import { api } from '../lib/api.ts';
import { channelName, dateTime, relativeTime } from '../lib/format.ts';
import {
  AREA_NOT_GRANTED_TEXT,
  authorText,
  CHANNEL_OPTIONS,
  endedOf,
  FACT_STATUS_TEXT,
  FACT_TYPE_TEXT,
  factName,
  factValue,
  SOURCE_KIND_TEXT,
  SOURCE_STATE_TEXT,
  sizeText,
  STATUS_TEXT,
  VIEW_OPTIONS,
} from '../lib/support.ts';
import { Select } from '../parts/select.tsx';
import { SupportBanner } from '../parts/support-banner.tsx';

/**
 * SCR-OPS-004 Support session (DSH-06, UC-33 2; FEAT-063 ui-design): read-only views of the
 * granted areas under the support banner. Any read answering 403 `support_ended` replaces the
 * page with the ended state; the session itself is re-checked every 30 s.
 */

interface Ctx {
  session: SupportSession;
  report: (err: unknown) => void;
}
const SupportContext = createContext<Ctx | null>(null);
const useSupport = () => {
  const ctx = useContext(SupportContext);
  if (!ctx) throw new Error('useSupport needs the support layout');
  return ctx;
};

/** Hands a read's error to the layout, which closes the view on `support_ended`. */
function useReport(error: unknown) {
  const { report } = useSupport();
  useEffect(() => {
    if (error) report(error);
  }, [error, report]);
}

export function SupportLayout() {
  const { id = '' } = useParams();
  const session = useQuery({
    queryKey: ['ops-support', id],
    queryFn: () => api.supportSession(id),
    refetchInterval: 30_000,
    retry: false,
  });
  const tenant = useQuery({ queryKey: ['ops-tenant', id], queryFn: () => api.tenant(id) });
  const [ended, setEnded] = useState<string | null>(null);
  // "Conversations" stays current on a conversation's page too.
  const onKnowledge = useLocation().pathname.endsWith('/support/knowledge');
  const sessionEnded = session.error ? endedOf(session.error) : null;
  const reason = ended ?? sessionEnded;
  const [report] = useState(() => (err: unknown) => {
    const text = endedOf(err);
    if (text && text !== AREA_NOT_GRANTED_TEXT) setEnded(text);
  });

  const name = session.data?.tenant.name ?? tenant.data?.name ?? null;
  if (reason)
    return (
      <main id="main" className="ops__main">
        <EmptyState
          title="Support access ended"
          action={
            <Button asChild variant="secondary">
              <Link to={`/tenants/${id}`}>{name ? `Back to ${name}` : 'Back to the business'}</Link>
            </Button>
          }
        >
          {reason}
        </EmptyState>
      </main>
    );

  if (session.isError)
    return (
      <main id="main" className="ops__main">
        <ErrorState
          title="We couldn't open this support session."
          action={
            <Button variant="secondary" onClick={() => void session.refetch()}>
              Try again
            </Button>
          }
        />
      </main>
    );

  if (!session.data)
    return (
      <main id="main" className="ops__main" aria-busy="true">
        <div aria-hidden="true">
          <div className="skeleton-line skeleton-title" />
          <div className="skeleton-card" />
        </div>
      </main>
    );

  const s = session.data;
  return (
    <SupportContext.Provider value={{ session: s, report }}>
      <main id="main" className="ops__main support-main">
        <SupportBanner session={s} />
        <h1 className="page-title">{s.tenant.name}</h1>
        <nav className="tabs" aria-label="Support areas">
          {s.areas.includes('conversations') && (
            <Link
              className="tabs__tab"
              to={`/tenants/${id}/support`}
              aria-current={onKnowledge ? undefined : 'page'}
            >
              Conversations
            </Link>
          )}
          {s.areas.includes('knowledge') && (
            <Link
              className="tabs__tab"
              to={`/tenants/${id}/support/knowledge`}
              aria-current={onKnowledge ? 'page' : undefined}
            >
              Knowledge
            </Link>
          )}
        </nav>
        <Outlet />
      </main>
    </SupportContext.Provider>
  );
}

/** The index tab: Conversations when granted, else straight to Knowledge. */
export function SupportIndex() {
  const { session } = useSupport();
  if (!session.areas.includes('conversations')) return <Navigate to="knowledge" replace />;
  return <SupportConversations />;
}

function NotGranted() {
  return <EmptyState title="Not available">{AREA_NOT_GRANTED_TEXT}</EmptyState>;
}

function SupportConversations() {
  const { session } = useSupport();
  const id = session.tenant.id;
  const [params, setParams] = useSearchParams();
  const view = (params.get('view') ?? 'open') as InboxView;
  const channel = (params.get('channel') ?? '') as ConversationChannel | '';
  const list = useInfiniteQuery({
    queryKey: ['ops-support-convs', id, view, channel],
    queryFn: ({ pageParam }) =>
      api.supportConversations(id, {
        view,
        ...(channel ? { channel } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
    retry: false,
  });
  useReport(list.error);
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value && !(key === 'view' && value === 'open')) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const rows = list.data?.pages.flatMap((p) => p.conversations) ?? [];
  if (endedOf(list.error) === AREA_NOT_GRANTED_TEXT) return <NotGranted />;
  return (
    <section className="card support-section" aria-labelledby="support-convs-title">
      <h2 className="section-title" id="support-convs-title">
        Conversations
      </h2>
      <div className="ops-filters">
        <Select
          id="support-view"
          label="View"
          value={view}
          onChange={(v) => set('view', v)}
          options={VIEW_OPTIONS}
        />
        <Select
          id="support-channel"
          label="Channel"
          value={channel}
          onChange={(v) => set('channel', v)}
          options={CHANNEL_OPTIONS}
        />
      </div>
      {list.isPending ? (
        <div aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton-row" />
          ))}
        </div>
      ) : list.isError && !rows.length ? (
        <ErrorState
          title="We couldn't load conversations."
          action={
            <Button variant="secondary" onClick={() => void list.refetch()}>
              Try again
            </Button>
          }
        />
      ) : rows.length === 0 ? (
        <p>No conversations in this view.</p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          tabIndex={0}
          aria-labelledby="support-convs-title"
        >
          <table className="ops-table" data-testid="support-conversations">
            <thead>
              <tr>
                <th scope="col">Contact</th>
                <th scope="col">Channel</th>
                <th scope="col">Status</th>
                <th scope="col">Last message</th>
                <th scope="col">Last activity</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <th scope="row">
                    <Link to={`/tenants/${id}/support/conversations/${c.id}`}>
                      {c.subject ?? 'Visitor'}
                    </Link>
                  </th>
                  <td>{channelName(c.channel)}</td>
                  <td>
                    <span className="chip chip--neutral">{STATUS_TEXT[c.status]}</span>
                  </td>
                  <td className="support-excerpt">{c.lastMessage ?? '—'}</td>
                  <td>
                    <time dateTime={c.lastMessageAt} title={dateTime(c.lastMessageAt)}>
                      {relativeTime(c.lastMessageAt)}
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.hasNextPage && (
        <div className="load-more">
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            aria-busy={list.isFetchingNextPage || undefined}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </section>
  );
}

export function SupportConversation() {
  const { session } = useSupport();
  const id = session.tenant.id;
  const { cid = '' } = useParams();
  const conv = useQuery({
    queryKey: ['ops-support-conv', id, cid],
    queryFn: () => api.supportConversation(id, cid),
    retry: false,
  });
  useReport(conv.error);
  const [earlier, setEarlier] = useState<{ messages: ThreadMessage[]; hasEarlier: boolean }>({
    messages: [],
    hasEarlier: true,
  });
  const loaded = conv.data ? [...earlier.messages, ...conv.data.thread.messages] : [];
  const hasEarlier = earlier.messages.length
    ? earlier.hasEarlier
    : (conv.data?.thread.hasEarlier ?? false);
  const more = useMutation({
    mutationFn: () => api.supportMessages(id, cid, loaded[0]!.seq),
    onSuccess: (page) =>
      setEarlier((e) => ({
        messages: [...page.messages, ...e.messages],
        hasEarlier: page.hasEarlier,
      })),
  });
  useReport(more.error);

  const back = (
    <Link className="back-link" to={`/tenants/${id}/support`}>
      <span aria-hidden="true">‹ </span>Conversations
    </Link>
  );
  if (endedOf(conv.error) === AREA_NOT_GRANTED_TEXT) return <NotGranted />;
  if (conv.isError)
    return (
      <>
        {back}
        <ErrorState
          title="We couldn't load this conversation."
          action={
            <Button variant="secondary" onClick={() => void conv.refetch()}>
              Try again
            </Button>
          }
        />
      </>
    );
  if (!conv.data)
    return (
      <div aria-hidden="true">
        <div className="skeleton-card" />
      </div>
    );
  const c = conv.data.summary;
  return (
    <>
      {back}
      <section className="card support-section" aria-labelledby="support-conv-title">
        <div className="support-conv__head">
          <h2 className="section-title" id="support-conv-title">
            {c.subject ?? 'Visitor'}
          </h2>
          <span>{channelName(c.channel)}</span>
          <span className="chip chip--neutral">{STATUS_TEXT[c.status]}</span>
        </div>
        <p className="caption">Read-only. Nothing you do here changes the conversation.</p>
        {hasEarlier && loaded.length > 0 && (
          <div className="load-more">
            <Button
              variant="secondary"
              disabled={more.isPending}
              aria-busy={more.isPending || undefined}
              onClick={() => more.mutate()}
            >
              {more.isPending ? 'Loading…' : 'Show earlier messages'}
            </Button>
          </div>
        )}
        <ol className="support-thread" aria-label="Messages" data-testid="support-thread">
          {loaded.map((m) => (
            <li key={m.id} className={`support-msg support-msg--${m.author}`}>
              {m.body && (
                <>
                  <p className="support-msg__meta">
                    {authorText(m)} · <time dateTime={m.createdAt}>{dateTime(m.createdAt)}</time>
                  </p>
                  <p className="support-msg__body">{m.body}</p>
                </>
              )}
              {m.attachments && m.attachments.length > 0 && (
                <ul className="support-msg__files">
                  {m.attachments.map((a) => (
                    <li key={a.id}>
                      {a.name} ({sizeText(a.size)})
                    </li>
                  ))}
                </ul>
              )}
              {m.notice && <p className="support-msg__notice">{m.notice}</p>}
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

const STATUS_OPTIONS: [string, string][] = [
  ['', 'Any status'],
  ...Object.entries(FACT_STATUS_TEXT),
];
const TYPE_OPTIONS: [string, string][] = [['', 'Any type'], ...Object.entries(FACT_TYPE_TEXT)];

export function SupportKnowledge() {
  const { session } = useSupport();
  if (!session.areas.includes('knowledge')) return <NotGranted />;
  return (
    <>
      <SupportFacts />
      <SupportSources />
    </>
  );
}

function SupportFacts() {
  const { session } = useSupport();
  const id = session.tenant.id;
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<FactStatus | ''>('');
  const [type, setType] = useState<FactType | ''>('');
  const facts = useInfiniteQuery({
    queryKey: ['ops-support-facts', id, q, status, type],
    queryFn: ({ pageParam }) =>
      api.supportFacts(id, {
        ...(q ? { q } : {}),
        ...(status ? { status } : {}),
        ...(type ? { type } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor ?? undefined,
    retry: false,
  });
  useReport(facts.error);
  const rows = facts.data?.pages.flatMap((p) => p.facts) ?? [];
  const search = (e: FormEvent) => {
    e.preventDefault();
    setQ(draft.trim());
  };
  return (
    <section className="card support-section" aria-labelledby="support-facts-title">
      <h2 className="section-title" id="support-facts-title">
        Facts
      </h2>
      <div className="ops-filters">
        <form className="field ops-filters__search" role="search" onSubmit={search}>
          <label className="field__label" htmlFor="support-fact-q">
            Search facts
          </label>
          <input
            id="support-fact-q"
            className="input"
            type="search"
            maxLength={100}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </form>
        <Select
          id="support-fact-status"
          label="Status"
          value={status}
          onChange={(v) => setStatus(v as FactStatus | '')}
          options={STATUS_OPTIONS}
        />
        <Select
          id="support-fact-type"
          label="Type"
          value={type}
          onChange={(v) => setType(v as FactType | '')}
          options={TYPE_OPTIONS}
        />
      </div>
      {facts.isPending ? (
        <div aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton-row" />
          ))}
        </div>
      ) : facts.isError && !rows.length ? (
        <ErrorState
          title="We couldn't load facts."
          action={
            <Button variant="secondary" onClick={() => void facts.refetch()}>
              Try again
            </Button>
          }
        />
      ) : rows.length === 0 ? (
        <p>No facts match.</p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          tabIndex={0}
          aria-labelledby="support-facts-title"
        >
          <table className="ops-table" data-testid="support-facts">
            <thead>
              <tr>
                <th scope="col">Type</th>
                <th scope="col">Name or question</th>
                <th scope="col">Value</th>
                <th scope="col">Status</th>
                <th scope="col">Updated</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.id}>
                  <td>{FACT_TYPE_TEXT[f.type]}</td>
                  <th scope="row">{factName(f)}</th>
                  <td className="support-excerpt">{factValue(f)}</td>
                  <td>
                    <span className="chip chip--neutral">{FACT_STATUS_TEXT[f.status]}</span>
                  </td>
                  <td>{dateTime(f.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {facts.hasNextPage && (
        <div className="load-more">
          <Button
            variant="secondary"
            disabled={facts.isFetchingNextPage}
            aria-busy={facts.isFetchingNextPage || undefined}
            onClick={() => void facts.fetchNextPage()}
          >
            {facts.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </section>
  );
}

function SupportSources() {
  const { session } = useSupport();
  const id = session.tenant.id;
  const sources = useQuery({
    queryKey: ['ops-support-sources', id],
    queryFn: () => api.supportSources(id),
    retry: false,
  });
  useReport(sources.error);
  const rows = sources.data?.sources ?? [];
  return (
    <section className="card support-section" aria-labelledby="support-sources-title">
      <h2 className="section-title" id="support-sources-title">
        Sources
      </h2>
      {sources.isPending ? (
        <div aria-hidden="true">
          <div className="skeleton-row" />
        </div>
      ) : sources.isError ? (
        <ErrorState
          title="We couldn't load sources."
          action={
            <Button variant="secondary" onClick={() => void sources.refetch()}>
              Try again
            </Button>
          }
        />
      ) : rows.length === 0 ? (
        <p>No sources yet.</p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          tabIndex={0}
          aria-labelledby="support-sources-title"
        >
          <table className="ops-table" data-testid="support-sources">
            <thead>
              <tr>
                <th scope="col">Kind</th>
                <th scope="col">Name or URL</th>
                <th scope="col">State</th>
                <th scope="col">Last updated</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  <td>{SOURCE_KIND_TEXT[s.kind]}</td>
                  <th scope="row">{s.url ?? s.name}</th>
                  <td>{SOURCE_STATE_TEXT[s.status]}</td>
                  <td>{dateTime(s.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
