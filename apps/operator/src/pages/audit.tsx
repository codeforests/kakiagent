import { Button, EmptyState, ErrorState } from '@kaki/ui';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { api } from '../lib/api.ts';
import {
  ACTION_GROUPS,
  ACTION_TEXT,
  actorText,
  auditFiltersFromSearch,
  auditFiltersToSearch,
  dateRangeError,
  detailText,
  type AuditFilters,
} from '../lib/audit.ts';
import { Field } from '../lib/field.tsx';
import { describedBy } from '../lib/form.ts';
import { dateTimeSeconds } from '../lib/format.ts';

const EMPTY: AuditFilters = { operator: '', action: '', tenant: '', from: '', to: '' };

/** SCR-OPS-008 Operator audit: every operator action, newest first; append-only (DSH-06). */
export function AuditPage() {
  const [search, setSearch] = useSearchParams();
  const location = useLocation();
  const filters = auditFiltersFromSearch(search);
  const rangeError = dateRangeError(filters);
  const [stateTenantName] = useState(
    () => (location.state as { tenantName?: string } | null)?.tenantName ?? null,
  );
  const operators = useQuery({ queryKey: ['ops-operators'], queryFn: api.operators });

  const params = {
    operator: filters.operator || undefined,
    action: filters.action || undefined,
    tenant: filters.tenant || undefined,
    from: filters.from || undefined,
    to: rangeError ? undefined : filters.to || undefined,
  };
  const audit = useInfiniteQuery({
    queryKey: ['ops-audit', params],
    queryFn: ({ pageParam }) =>
      api.audit({ ...params, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const set = (patch: Partial<AuditFilters>) =>
    setSearch(auditFiltersToSearch({ ...filters, ...patch }));
  const items = audit.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = Object.values(filters).some(Boolean);
  const tenantName =
    items.find((e) => e.tenant?.id === filters.tenant)?.tenant?.name ??
    stateTenantName ??
    'this tenant';

  return (
    <main id="main" className="ops__main" aria-busy={audit.isPending || undefined}>
      <div className="page-head page-head--stack">
        <h1 className="page-title">Operator audit</h1>
        <p className="caption">
          Every action an operator takes. Entries can&apos;t be changed or deleted.
        </p>
      </div>
      <form className="ops-filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <label className="field__label" htmlFor="a-operator">
            Operator
          </label>
          <select
            id="a-operator"
            className="input"
            value={filters.operator}
            onChange={(e) => set({ operator: e.target.value })}
          >
            <option value="">All operators</option>
            {operators.data?.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
                {o.status === 'disabled' ? ' (disabled)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="a-action">
            Action
          </label>
          <select
            id="a-action"
            className="input"
            value={filters.action}
            onChange={(e) => set({ action: e.target.value })}
          >
            <option value="">All actions</option>
            {ACTION_GROUPS.map(([group, actions]) => (
              <optgroup key={group} label={group}>
                {actions.map((a) => (
                  <option key={a} value={a}>
                    {ACTION_TEXT[a]}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="a-from">
            From
          </label>
          <input
            id="a-from"
            className="input"
            type="date"
            value={filters.from}
            onChange={(e) => set({ from: e.target.value })}
          />
        </div>
        <Field id="a-to" label="To" error={rangeError ?? undefined}>
          <input
            id="a-to"
            className="input"
            type="date"
            value={filters.to}
            min={filters.from || undefined}
            onChange={(e) => set({ to: e.target.value })}
            aria-invalid={rangeError ? true : undefined}
            aria-describedby={describedBy('a-to', rangeError)}
          />
        </Field>
        {filtered && (
          <Button type="button" variant="ghost" onClick={() => setSearch(new URLSearchParams())}>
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

      {audit.isError && (
        <ErrorState
          title="We couldn't load the operator audit."
          action={
            <Button variant="secondary" onClick={() => void audit.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {audit.isSuccess &&
        items.length === 0 &&
        (filtered ? (
          <EmptyState
            title="No entries match these filters."
            action={
              <Button variant="secondary" onClick={() => setSearch(auditFiltersToSearch(EMPTY))}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState title="No operator actions yet." />
        ))}
      {(audit.isPending || items.length > 0) && (
        <section className="card card--table">
          <div className="table-scroll" role="region" tabIndex={0} aria-labelledby="audit-caption">
            <table className="ops-table">
              <caption id="audit-caption" className="sr-only">
                Operator audit
              </caption>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Operator</th>
                  <th scope="col">Action</th>
                  <th scope="col">Tenant</th>
                  <th scope="col">Detail</th>
                  <th scope="col">IP</th>
                </tr>
              </thead>
              <tbody>
                {audit.isPending
                  ? Array.from({ length: 8 }, (_, i) => (
                      <tr key={i} aria-hidden="true">
                        <td colSpan={6}>
                          <div className="skeleton-line" />
                        </td>
                      </tr>
                    ))
                  : items.map((e) => (
                      <tr key={e.seq}>
                        <th scope="row" className="ops-table__time">
                          <time dateTime={e.at}>{dateTimeSeconds(e.at)}</time>
                        </th>
                        <td>{actorText(e)}</td>
                        <td>{ACTION_TEXT[e.action]}</td>
                        <td>
                          {e.tenant ? (
                            <Link to={`/tenants/${e.tenant.id}`}>{e.tenant.name}</Link>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>{detailText(e) || '—'}</td>
                        <td className="mono">{e.ip ?? '—'}</td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {audit.isSuccess
          ? `Showing ${items.length} ${items.length === 1 ? 'entry' : 'entries'}`
          : ''}
      </p>
      {audit.hasNextPage && (
        <div className="load-more">
          <Button
            variant="secondary"
            disabled={audit.isFetchingNextPage}
            aria-busy={audit.isFetchingNextPage || undefined}
            onClick={() => void audit.fetchNextPage()}
          >
            {audit.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </main>
  );
}
