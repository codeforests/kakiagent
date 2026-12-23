import type { OpsTenantDetail } from '@kaki/contracts';
import { Button, EmptyState, ErrorState, MetaGrid } from '@kaki/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { api, errorCode, ME_KEY } from '../lib/api.ts';
import { useToast } from '../lib/form.ts';
import {
  channelName,
  codeText,
  count,
  dateTime,
  deletionText,
  dayDate,
  PLAN_NAMES,
  reasonText,
  relativeTime,
  shortDate,
  spendText,
} from '../lib/format.ts';
import { PlanChip, StateChip } from '../parts/chips.tsx';
import { FairUseMeter } from '../parts/meter.tsx';
import { ToastRegion } from '../parts/toast.tsx';
import { SupportCard } from './tenant-support.tsx';
import {
  CancelPlanChangeDialog,
  ChangePlanDialog,
  SuspendDialog,
  UnsuspendDialog,
  type ActionResult,
} from './tenant-dialogs.tsx';
type Open = null | 'plan' | 'suspend' | 'unsuspend' | 'cancel-plan';

/** SCR-OPS-003 Tenant: metadata, usage and channels, plan change and suspension (DSH-06). */
export function TenantPage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const back = (location.state as { back?: string } | null)?.back;
  const queryClient = useQueryClient();
  const key = ['ops-tenant', id];
  const tenant = useQuery({ queryKey: key, queryFn: () => api.tenant(id) });
  const me = useQuery({ queryKey: ME_KEY, queryFn: api.me });
  const [toast, setToast] = useToast();
  const [open, setOpen] = useState<Open>(null);
  const [conflict, setConflict] = useState(false);
  const focusAfter = useRef<'title' | 'banner' | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bannerRef = useRef<HTMLParagraphElement>(null);

  const backTo = `/tenants${back ? `?${back}` : ''}`;
  const t = tenant.data;

  const done = (r: ActionResult) => {
    if (r.kind === 'conflict') {
      setConflict(true);
      focusAfter.current = 'title';
      setOpen(null);
      void tenant.refetch();
      return;
    }
    queryClient.setQueryData(key, r.detail);
    setConflict(false);
    setToast({ text: r.toast });
    // Suspend/unsuspend replace the button that opened the dialog.
    focusAfter.current = open === 'suspend' ? 'banner' : open === 'unsuspend' ? 'title' : null;
    setOpen(null);
  };
  const onCloseAutoFocus = (e: Event) => {
    const target = focusAfter.current;
    focusAfter.current = null;
    if (!target) return;
    e.preventDefault();
    // The banner renders with the fresh data: focus on the next frame.
    requestAnimationFrame(() => (target === 'banner' ? bannerRef : titleRef).current?.focus());
  };

  if (tenant.isError && errorCode(tenant.error) === 'not_found')
    return (
      <main id="main" className="ops__main">
        <EmptyState
          title="This tenant doesn't exist."
          action={
            <Button asChild variant="secondary">
              <Link to={backTo}>Back to tenants</Link>
            </Button>
          }
        />
      </main>
    );

  return (
    <main id="main" className="ops__main" aria-busy={tenant.isPending || undefined}>
      <Link className="back-link" to={backTo}>
        <span aria-hidden="true">‹ </span>Tenants
      </Link>
      {tenant.isError && !t && (
        <ErrorState
          title="We couldn't load this tenant."
          action={
            <Button variant="secondary" onClick={() => void tenant.refetch()}>
              Try again
            </Button>
          }
        />
      )}
      {tenant.isPending && (
        <div aria-hidden="true">
          <div className="skeleton-line skeleton-title" />
          <div className="tenant-grid">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton-card" />
            ))}
          </div>
        </div>
      )}
      {t && (
        <>
          <div className="tenant-head">
            <div className="tenant-head__main">
              <h1 className="page-title" ref={titleRef} tabIndex={-1}>
                {t.name}
              </h1>
              <p className="tenant-head__meta">
                <span className="mono">{t.slug}</span>
                <StateChip status={t.status} />
                <PlanChip row={t} caption={false} />
              </p>
            </div>
            <Link to={`/audit?tenant=${t.id}`} state={{ tenantName: t.name }}>
              Operator audit for this tenant
            </Link>
          </div>
          {conflict && (
            <div className="alert alert--info" role="status">
              <p>Another operator changed this tenant. Check its state and try again.</p>
            </div>
          )}
          {t.suspension && (
            <div className="alert alert--danger">
              <p className="alert__title" ref={bannerRef} tabIndex={-1}>
                Suspended
              </p>
              <p>
                Since {dateTime(t.suspension.at)} by {t.suspension.by?.name ?? 'an operator'} ·{' '}
                {reasonText(t.suspension.reason)}. The AI is stopped on every channel, the widget is
                off and the team can&apos;t open the dashboard. Nothing has been deleted.
              </p>
              <Button variant="secondary" onClick={() => setOpen('unsuspend')}>
                Unsuspend…
              </Button>
            </div>
          )}
          {t.deletion && (
            <div className="alert alert--danger" data-testid="deletion-alert">
              <p className="alert__title">Scheduled for deletion</p>
              <p>{deletionText(t.deletion)}</p>
            </div>
          )}
          <div className="tenant-grid">
            {/* Plan and suspend are closed while the tenant is deleting (FEAT-010 D12). */}
            <PlanCard
              t={t}
              onChange={t.status === 'deleting' ? undefined : () => setOpen('plan')}
              onCancelPending={t.status === 'deleting' ? undefined : () => setOpen('cancel-plan')}
            />
            <UsageCard t={t} />
            <ChannelsCard t={t} />
            <AccountCard t={t} />
            <SupportCard t={t} stepUpFresh={me.data?.stepUpFresh ?? false} />
            {t.status === 'active' && (
              <section className="card" aria-labelledby="status-title">
                <h2 className="section-title" id="status-title">
                  Status
                </h2>
                <p>
                  Suspending stops the AI on every channel, turns the widget off and blocks the
                  team&apos;s dashboard. Messages still arrive and nothing is deleted.
                </p>
                <Button variant="danger" onClick={() => setOpen('suspend')}>
                  Suspend…
                </Button>
              </section>
            )}
          </div>
          {me.data && open === 'plan' && (
            <ChangePlanDialog
              tenant={t}
              stepUpFresh={me.data.stepUpFresh}
              onClose={() => setOpen(null)}
              onDone={done}
              onCloseAutoFocus={onCloseAutoFocus}
            />
          )}
          {me.data && open === 'cancel-plan' && (
            <CancelPlanChangeDialog
              tenant={t}
              stepUpFresh={me.data.stepUpFresh}
              onClose={() => setOpen(null)}
              onDone={done}
              onCloseAutoFocus={onCloseAutoFocus}
            />
          )}
          {me.data && open === 'suspend' && (
            <SuspendDialog
              tenant={t}
              stepUpFresh={me.data.stepUpFresh}
              onClose={() => setOpen(null)}
              onDone={done}
              onCloseAutoFocus={onCloseAutoFocus}
            />
          )}
          {me.data && open === 'unsuspend' && (
            <UnsuspendDialog
              tenant={t}
              stepUpFresh={me.data.stepUpFresh}
              onClose={() => setOpen(null)}
              onDone={done}
              onCloseAutoFocus={onCloseAutoFocus}
            />
          )}
        </>
      )}
      <ToastRegion toast={toast} />
    </main>
  );
}

function PlanCard({
  t,
  onChange,
  onCancelPending,
}: {
  t: OpsTenantDetail;
  onChange: (() => void) | undefined;
  onCancelPending: (() => void) | undefined;
}) {
  const pending = t.pendingDowngrade;
  const trial =
    t.planState === 'trial' && t.trialEndsAt
      ? `Ends ${shortDate(t.trialEndsAt)}`
      : t.planState === 'trial_ended' && t.trialEndsAt
        ? `Ended ${shortDate(t.trialEndsAt)}; on ${PLAN_NAMES[t.plan]} until a plan is assigned`
        : '—';
  return (
    <section className="card" aria-labelledby="plan-title">
      <h2 className="section-title" id="plan-title">
        Plan
      </h2>
      <MetaGrid
        items={[
          {
            label: 'Plan',
            value: `${PLAN_NAMES[t.plan]}${t.planState === 'assigned' ? '' : ' (trial)'}`,
          },
          { label: 'Trial', value: trial },
          {
            label: 'Assigned',
            value: t.planAssignedAt
              ? `${dayDate(t.planAssignedAt)} by ${t.planAssignedBy?.name ?? 'an operator'}`
              : 'Not yet',
          },
          { label: 'Fair use', value: `${count(t.fairUse)} conversations a month` },
          // FEAT-067 ui-design SCR-OPS-003: a downgrade over the limits, waiting for its date.
          ...(pending
            ? [
                { label: 'Changes to', value: PLAN_NAMES[pending.to], testId: 'pending-to' },
                { label: 'On', value: dayDate(pending.effectiveAt) },
                {
                  label: "Owner's choice",
                  value: pending.chosenAt ? `Saved ${dayDate(pending.chosenAt)}` : 'Not yet',
                },
              ]
            : []),
        ]}
      />
      <div className="card-actions">
        {onChange && (
          <Button variant="secondary" onClick={onChange}>
            Change plan…
          </Button>
        )}
        {pending && onCancelPending && (
          <Button variant="danger-ghost" onClick={onCancelPending}>
            Cancel plan change…
          </Button>
        )}
      </div>
    </section>
  );
}

function UsageCard({ t }: { t: OpsTenantDetail }) {
  const u = t.usage;
  return (
    <section className="card" aria-labelledby="usage-title">
      <h2 className="section-title" id="usage-title">
        Usage
      </h2>
      <MetaGrid
        items={[
          {
            label: 'Conversations this month',
            value: <FairUseMeter used={u.conversationsThisMonth} fairUse={u.fairUse} />,
          },
          { label: 'Last month', value: count(u.conversationsLastMonth) },
          { label: 'LLM spend this month', value: spendText(u.spendUsdThisMonth) },
          { label: 'Last 30 days', value: spendText(u.spendUsd30d) },
          {
            label: 'Last active',
            value: t.lastActiveAt ? (
              <time dateTime={t.lastActiveAt} title={dateTime(t.lastActiveAt)}>
                {relativeTime(t.lastActiveAt)}
              </time>
            ) : (
              'Not yet'
            ),
          },
        ]}
      />
      <p className="caption">Spend is at model list prices in US dollars.</p>
    </section>
  );
}

function ChannelsCard({ t }: { t: OpsTenantDetail }) {
  return (
    <section className="card" aria-labelledby="channels-title">
      <h2 className="section-title" id="channels-title">
        Channels
      </h2>
      {t.channelList.length === 0 ? (
        <p>No channels connected.</p>
      ) : (
        <div className="table-scroll" role="region" tabIndex={0} aria-labelledby="channels-title">
          <table className="ops-table">
            <thead>
              <tr>
                <th scope="col">Channel</th>
                <th scope="col">State</th>
                <th scope="col">Health</th>
                <th scope="col">Problem since</th>
              </tr>
            </thead>
            <tbody>
              {t.channelList.map((c, i) => (
                <tr key={`${c.kind}-${i}`}>
                  <th scope="row">{channelName(c.kind)}</th>
                  <td>{c.state === 'live' ? 'Live' : 'Offline'}</td>
                  <td>
                    {c.health === 'ok'
                      ? 'OK'
                      : c.health === 'unknown'
                        ? 'Not checked'
                        : `Problem: ${codeText(c.healthReason ?? c.health)}`}
                  </td>
                  <td>{c.degradedSince ? dateTime(c.degradedSince) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function AccountCard({ t }: { t: OpsTenantDetail }) {
  return (
    <section className="card" aria-labelledby="account-title">
      <h2 className="section-title" id="account-title">
        Account
      </h2>
      <MetaGrid
        items={[
          { label: 'Created', value: dayDate(t.createdAt) },
          {
            label: t.owners.length === 1 ? 'Owner' : 'Owners',
            value:
              t.owners.length === 0 ? (
                '—'
              ) : (
                <ul className="owner-list">
                  {t.owners.map((o) => (
                    <li key={o.email}>
                      {o.name && <span>{o.name}</span>}{' '}
                      <span className="owner-list__email">{o.email}</span>
                    </li>
                  ))}
                </ul>
              ),
          },
          { label: 'Members', value: count(t.members) },
          { label: 'Two-step required', value: t.mfaRequired ? 'Yes' : 'No' },
          { label: 'AI', value: t.aiPaused ? 'Paused by the business' : 'Running' },
        ]}
      />
    </section>
  );
}
