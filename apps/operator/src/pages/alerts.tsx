import { OPS_ALERT_KINDS, type OpsAlert, type OpsAlertList } from '@kaki/contracts';
import { Button, EmptyState, ErrorState } from '@kaki/ui';
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  ALERTS_KEY,
  KIND_TEXT,
  alertDetailText,
  alertIncidentId,
  alertFiltersFromSearch,
  alertFiltersToSearch,
  alertStatusText,
  focusAfterAcknowledge,
  type AlertFilters,
} from '../lib/alerts.ts';
import { api } from '../lib/api.ts';
import { dateTime } from '../lib/format.ts';

const DEFAULTS: AlertFilters = { state: 'open', kind: '', tenant: '' };
const STATES = [
  ['open', 'Open'],
  ['acknowledged', 'Acknowledged'],
  ['all', 'All'],
] as const;

// Kind icons (24-px outline, design.md §2.4), always beside the kind text; never colour alone.
const KIND_ICON: Record<OpsAlert['kind'], string> = {
  spend_spike: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  conversation_limit: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8',
  message_limit: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8',
  automation_suspect: 'M5 8h14v11H5zM12 4v4M9 13h.01M15 13h.01M9 16h6',
  incident_notice_due: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6zM12 8v4l2 2',
  incident_notice_failed: 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6zM12 8v4M12 16h.01',
};

/** SCR-OPS-006 Alerts: spend spikes and abuse flags across all tenants (GOV-13, UC-34). */
export function AlertsPage() {
  const [search, setSearch] = useSearchParams();
  const filters = alertFiltersFromSearch(search);
  const queryClient = useQueryClient();
  const params = {
    state: filters.state,
    kind: filters.kind || undefined,
    tenant: filters.tenant || undefined,
  };
  const key = [...ALERTS_KEY, 'list', params] as const;
  const alerts = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) =>
      api.alerts({ ...params, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  // Acknowledge: the row's pending state, where focus goes next, the live status line.
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const focusTo = useRef<string | 'caption' | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const items = alerts.data?.pages.flatMap((p) => p.alerts) ?? [];

  const acknowledge = useMutation({
    mutationFn: (id: string) => api.acknowledgeAlert(id),
    onMutate: (id) => {
      setPendingId(id);
      setFailed(false);
    },
    onSuccess: (updated) => {
      const openIds = items.filter((a) => !a.acknowledged).map((a) => a.id);
      focusTo.current = focusAfterAcknowledge(openIds, updated.id) ?? 'caption';
      queryClient.setQueryData<InfiniteData<OpsAlertList, string>>(key, (data) =>
        data
          ? {
              ...data,
              pages: data.pages.map((p) => ({
                ...p,
                alerts:
                  filters.state === 'open'
                    ? p.alerts.filter((a) => a.id !== updated.id)
                    : p.alerts.map((a) => (a.id === updated.id ? updated : a)),
              })),
            }
          : data,
      );
      setSaid('Alert acknowledged');
      // The nav count and the other views (this list keeps its updated cache until then).
      void queryClient.invalidateQueries({ queryKey: ALERTS_KEY });
    },
    onError: () => setFailed(true),
    onSettled: () => setPendingId(null),
  });

  useEffect(() => {
    const target = focusTo.current;
    if (!target) return;
    focusTo.current = null;
    const button =
      target === 'caption'
        ? null
        : tableRef.current?.querySelector<HTMLButtonElement>(`[data-ack="${target}"]`);
    // The table is gone once the last open alert is acknowledged: the page title instead.
    (
      button ??
      tableRef.current?.querySelector<HTMLElement>('caption') ??
      headingRef.current
    )?.focus();
  });

  const set = (patch: Partial<AlertFilters>) => {
    setSaid(null);
    setFailed(false);
    setSearch(alertFiltersToSearch({ ...filters, ...patch }));
  };
  const filtered = filters.state !== 'open' || !!filters.kind || !!filters.tenant;
  const tenantName =
    items.find((a) => a.tenant.id === filters.tenant)?.tenant.name ?? 'this tenant';
  const showing = alerts.isSuccess
    ? `Showing ${items.length} ${items.length === 1 ? 'alert' : 'alerts'}`
    : '';

  return (
    <main id="main" className="ops__main" aria-busy={alerts.isPending || undefined}>
      <div className="page-head page-head--stack">
        <h1 className="page-title" ref={headingRef} tabIndex={-1}>
          Alerts
        </h1>
        <p className="caption">
          Spend spikes and abuse flags across all tenants. Acknowledging hides an alert from Open;
          nothing changes for the tenant.
        </p>
      </div>
      <form className="ops-filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <span className="field__label" id="al-show">
            Show
          </span>
          <div className="segmented" role="radiogroup" aria-labelledby="al-show">
            {STATES.map(([value, label]) => (
              <label key={value} className="segmented__option">
                <input
                  type="radio"
                  name="alert-state"
                  checked={filters.state === value}
                  onChange={() => set({ state: value })}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="al-kind">
            Kind
          </label>
          <select
            id="al-kind"
            className="input"
            value={filters.kind}
            onChange={(e) => set({ kind: e.target.value as AlertFilters['kind'] })}
          >
            <option value="">All</option>
            {OPS_ALERT_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_TEXT[k]}
              </option>
            ))}
          </select>
        </div>
        {filtered && (
          <Button type="button" variant="ghost" onClick={() => set(DEFAULTS)}>
            Clear filters
          </Button>
        )}
      </form>
      {filters.tenant && (
        <div className="filter-chips">
          <span className="filter-chip">
            Tenant: {tenantName}
            <button
              type="button"
              className="filter-chip__remove"
              onClick={() => set({ tenant: '' })}
            >
              <span aria-hidden="true">×</span>
              <span className="sr-only">Remove tenant filter</span>
            </button>
          </span>
        </div>
      )}

      {alerts.isError && (
        <ErrorState
          title="We couldn't load alerts."
          action={
            <Button variant="secondary" onClick={() => void alerts.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {alerts.isSuccess &&
        items.length === 0 &&
        (filtered ? (
          <EmptyState
            title="No alerts match these filters."
            action={
              <Button variant="secondary" onClick={() => set(DEFAULTS)}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState title="No open alerts." />
        ))}
      {(alerts.isPending || items.length > 0) && (
        <section className="card card--table">
          <div className="table-scroll" role="region" tabIndex={0} aria-labelledby="alerts-caption">
            <table className="ops-table" ref={tableRef}>
              <caption id="alerts-caption" className="sr-only" tabIndex={-1}>
                Alerts
              </caption>
              <thead>
                <tr>
                  <th scope="col">Raised</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Tenant</th>
                  <th scope="col">Detail</th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {alerts.isPending
                  ? Array.from({ length: 6 }, (_, i) => (
                      <tr key={i} aria-hidden="true">
                        <td colSpan={6}>
                          <div className="skeleton-line" />
                        </td>
                      </tr>
                    ))
                  : items.map((a) => (
                      <tr key={a.id}>
                        <th scope="row" className="ops-table__time">
                          <time dateTime={a.raisedAt}>{dateTime(a.raisedAt)}</time>
                        </th>
                        <td>
                          <span className={`alert-kind alert-kind--${a.kind}`}>
                            <svg
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.75"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d={KIND_ICON[a.kind]} />
                            </svg>
                            {KIND_TEXT[a.kind]}
                          </span>
                        </td>
                        <td>
                          <Link to={`/tenants/${a.tenant.id}`}>{a.tenant.name}</Link>
                        </td>
                        <td>
                          {alertIncidentId(a) ? (
                            // FEAT-072: incident alerts open their incident.
                            <Link to={`/incidents/${alertIncidentId(a)}`}>
                              {alertDetailText(a)}
                            </Link>
                          ) : (
                            alertDetailText(a)
                          )}
                        </td>
                        <td>{alertStatusText(a)}</td>
                        <td>
                          {!a.acknowledged && (
                            <Button
                              variant="secondary"
                              data-ack={a.id}
                              // aria-disabled keeps focus on the button while pending, so a
                              // failure leaves it where it was (ui-design).
                              aria-disabled={pendingId === a.id || undefined}
                              onClick={() => {
                                if (!pendingId) acknowledge.mutate(a.id);
                              }}
                            >
                              {pendingId === a.id ? 'Acknowledging…' : 'Acknowledge'}
                              <span className="sr-only">
                                {' '}
                                {KIND_TEXT[a.kind]} for {a.tenant.name}
                              </span>
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {failed && (
        <p className="alert alert--danger" role="alert">
          Couldn&apos;t acknowledge. Try again.
        </p>
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {said ?? showing}
      </p>
      {alerts.hasNextPage && (
        <div className="load-more">
          <Button
            variant="secondary"
            disabled={alerts.isFetchingNextPage}
            aria-busy={alerts.isFetchingNextPage || undefined}
            onClick={() => {
              setSaid(null);
              void alerts.fetchNextPage();
            }}
          >
            {alerts.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </main>
  );
}
