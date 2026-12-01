import { Button, EmptyState, ErrorState } from '@kaki/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../lib/api.ts';
import {
  DEFAULT_FILTERS,
  filtersFromSearch,
  filtersToSearch,
  isFiltered,
  rangeText,
  toParams,
  withFilter,
  type TenantFilters,
} from '../lib/filters.ts';
import { useToast } from '../lib/form.ts';
import { count, dateTime, dayDate, relativeTime, spendText } from '../lib/format.ts';
import { ChannelDots, PlanChip, StateChip } from '../parts/chips.tsx';
import { FairUseMeter } from '../parts/meter.tsx';
import { Select } from '../parts/select.tsx';
import { ToastRegion } from '../parts/toast.tsx';

/** SCR-OPS-002 Tenants: every business with plan, state, usage and spend (DSH-06). */
export function TenantsPage() {
  const [search, setSearch] = useSearchParams();
  const filters = filtersFromSearch(search);
  const [toast] = useToast();
  const [q, setQ] = useState(filters.q);
  // Back/forward or "Clear filters" change the URL's q: the box follows it.
  const [urlQ, setUrlQ] = useState(filters.q);
  if (urlQ !== filters.q) {
    setUrlQ(filters.q);
    setQ(filters.q);
  }
  const latest = useRef(filters);
  useEffect(() => {
    latest.current = filters;
  });
  const regionRef = useRef<HTMLDivElement>(null);
  const pageChanged = useRef(false);

  const list = useQuery({
    queryKey: ['ops-tenants', filtersToSearch(filters).toString()],
    queryFn: () => api.tenants(toParams(filters)),
    placeholderData: keepPreviousData,
  });

  const apply = (next: TenantFilters) => setSearch(filtersToSearch(next), { replace: false });

  // The search box applies 300 ms after typing stops.
  useEffect(() => {
    if (q.trim() === latest.current.q.trim()) return;
    const timer = setTimeout(
      () => setSearch(filtersToSearch(withFilter(latest.current, { q }))),
      300,
    );
    return () => clearTimeout(timer);
  }, [q, setSearch]);

  // After Previous/Next, focus goes to the table region.
  useEffect(() => {
    if (pageChanged.current && !list.isFetching) {
      pageChanged.current = false;
      regionRef.current?.focus();
    }
  }, [list.isFetching]);

  const goPage = (page: number) => {
    pageChanged.current = true;
    apply(withFilter(filters, { page }));
  };

  const data = list.data;
  const loading = list.isPending;
  return (
    <main id="main" className="ops__main" aria-busy={loading || undefined}>
      <div className="page-head">
        <h1 className="page-title">Tenants</h1>
        {data && (
          <p className="caption">
            {count(data.total)} {data.total === 1 ? 'tenant' : 'tenants'}
          </p>
        )}
      </div>
      <form className="ops-filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <div className="field ops-filters__search">
          <label className="field__label" htmlFor="f-q">
            Search name or slug
          </label>
          <input
            id="f-q"
            className="input"
            type="search"
            maxLength={100}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Select
          id="f-plan"
          label="Plan"
          value={filters.plan}
          onChange={(v) => apply(withFilter(filters, { plan: v as TenantFilters['plan'] }))}
          options={[
            ['', 'All plans'],
            ['trial', 'Trial'],
            ['starter', 'Starter'],
            ['growth', 'Growth'],
            ['pro', 'Pro'],
          ]}
        />
        <Select
          id="f-state"
          label="State"
          value={filters.state}
          onChange={(v) => apply(withFilter(filters, { state: v as TenantFilters['state'] }))}
          options={[
            ['', 'All'],
            ['active', 'Active'],
            ['suspended', 'Suspended'],
            ['deleting', 'Deleting'],
          ]}
        />
        <Select
          id="f-health"
          label="Channels"
          value={filters.health}
          onChange={(v) => apply(withFilter(filters, { health: v as TenantFilters['health'] }))}
          options={[
            ['', 'All'],
            ['degraded', 'Any problem'],
          ]}
        />
        <label className="checkbox ops-filters__check">
          <input
            type="checkbox"
            checked={filters.overFairUse}
            onChange={(e) => apply(withFilter(filters, { overFairUse: e.target.checked }))}
          />
          Over fair use
        </label>
        <Select
          id="f-sort"
          label="Sort"
          value={filters.sort}
          onChange={(v) => apply(withFilter(filters, { sort: v as TenantFilters['sort'] }))}
          options={[
            ['name', 'Name'],
            ['created', 'Newest'],
            ['conversations', 'Most conversations'],
            ['spend', 'Highest spend'],
          ]}
        />
      </form>

      {list.isError && (
        <ErrorState
          title="We couldn't load tenants."
          action={
            <Button variant="secondary" onClick={() => void list.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {data && data.total === 0 && !isFiltered(filters) && (
        <EmptyState title="No tenants yet.">Businesses appear here when they sign up.</EmptyState>
      )}
      {data && data.items.length === 0 && isFiltered(filters) && (
        <EmptyState
          title="No tenants match these filters."
          action={
            <Button
              variant="secondary"
              onClick={() => {
                setQ('');
                apply(DEFAULT_FILTERS);
              }}
            >
              Clear filters
            </Button>
          }
        />
      )}
      {(loading || (data && data.items.length > 0)) && (
        <section className="card card--table">
          <div
            className="table-scroll"
            role="region"
            tabIndex={0}
            aria-labelledby="tenants-caption"
            ref={regionRef}
          >
            <table className="ops-table">
              <caption id="tenants-caption" className="sr-only">
                Tenants
              </caption>
              <thead>
                <tr>
                  <th scope="col">Business</th>
                  <th scope="col">Plan</th>
                  <th scope="col">State</th>
                  <th scope="col">Conversations (month)</th>
                  <th scope="col" className="num">
                    LLM spend (7 days)
                  </th>
                  <th scope="col">Channels</th>
                  <th scope="col">Last active</th>
                  <th scope="col">Created</th>
                </tr>
              </thead>
              <tbody>
                {loading
                  ? Array.from({ length: 8 }, (_, i) => (
                      <tr key={i} aria-hidden="true">
                        <td colSpan={8}>
                          <div className="skeleton-line" />
                        </td>
                      </tr>
                    ))
                  : data?.items.map((t) => (
                      <tr key={t.id}>
                        <th scope="row" className="ops-table__business">
                          <Link to={`/tenants/${t.id}`} state={{ back: search.toString() }}>
                            {t.name}
                          </Link>
                          <span className="mono caption">{t.slug}</span>
                        </th>
                        <td>
                          <PlanChip row={t} />
                        </td>
                        <td>
                          <StateChip status={t.status} />
                        </td>
                        <td>
                          <FairUseMeter used={t.conversationsThisMonth} fairUse={t.fairUse} />
                        </td>
                        <td className="num">{spendText(t.spendUsd7d)}</td>
                        <td>
                          <ChannelDots c={t.channels} />
                        </td>
                        <td>
                          {t.lastActiveAt ? (
                            <time dateTime={t.lastActiveAt} title={dateTime(t.lastActiveAt)}>
                              {relativeTime(t.lastActiveAt)}
                            </time>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          <time dateTime={t.createdAt}>{dayDate(t.createdAt)}</time>
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
          {data && (
            <nav className="pager" aria-label="Pages">
              <span>{rangeText(data.page, data.pageSize, data.total)}</span>
              <Button
                variant="secondary"
                disabled={data.page <= 1 || list.isFetching}
                onClick={() => goPage(data.page - 1)}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                disabled={data.page * data.pageSize >= data.total || list.isFetching}
                onClick={() => goPage(data.page + 1)}
              >
                Next
              </Button>
            </nav>
          )}
        </section>
      )}
      <ToastRegion toast={toast} />
    </main>
  );
}
