import type { Role } from '@kaki/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { Button } from '@kaki/ui';
import { canToggle, useAiStatus } from '../lib/ai-status.ts';
import { api } from '../lib/api.ts';
import { degradedBannerText, degradedChannels, useChannels } from '../lib/channels.ts';
import { useNow } from '../lib/approvals.ts';
import { planBanner, type PlanBanner } from '../lib/plan.ts';
import { bannerText } from '../lib/support-access.ts';
import { bannerDate, useTerms } from '../lib/terms.ts';
import { formatDay } from '../lib/privacy.ts';
import { PauseIcon } from './ai-status.tsx';

/**
 * The page-wide banner slot (design.md `banner`): in priority order, at most two at once.
 * FEAT-034 adds "Degraded channel" (#3); FEAT-057 adds "AI paused" (#1) above it; FEAT-063 adds
 * "Support access active" (#4); FEAT-067 adds "Trial / plan limit" (#2); FEAT-073 adds "Terms
 * re-acceptance needed" (#5).
 */
export function Banners({
  role,
  onResumeAi,
}: {
  role: Role | null | undefined;
  onResumeAi: () => void;
}) {
  const banners = [
    useAiPausedBanner(role, onResumeAi),
    usePlanBanner(role),
    useDegradedBanner(role),
    useSupportBanner(role),
    useTermsBanner(role),
  ]
    .filter(Boolean)
    .slice(0, 2);
  if (!banners.length) return null;
  return <div className="banners">{banners}</div>;
}

/** Every role, every page, while the AI is paused; not dismissible (FEAT-057 ui-design). */
function useAiPausedBanner(role: Role | null | undefined, onResume: () => void): ReactNode {
  const status = useAiStatus({ enabled: role !== undefined });
  if (!status.data?.status.paused) return null;
  const manager = canToggle(role);
  return (
    <div className="banner banner--danger" key="ai-paused" role="region" aria-label="AI paused">
      <PauseIcon size={20} />
      <p className="banner__text">
        AI is paused on all channels. Visitors see your fallback message.
        {!manager && ' Your team can still answer from the Inbox.'}
      </p>
      {manager && (
        <Button variant="secondary" className="banner__action" onClick={onResume}>
          Resume AI
        </Button>
      )}
    </div>
  );
}

const PLAN_DISMISSED = 'kaki.plan-banner-dismissed';

/**
 * Owners and Admins (FEAT-067 ui-design banner 2): a pending plan change (warning, not
 * dismissible), else trial ending or ended (info, dismissible for the browser session).
 */
function usePlanBanner(role: Role | null | undefined): ReactNode {
  const manager = role === 'owner' || role === 'admin';
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: manager });
  const now = useNow(60_000);
  const { pathname } = useLocation();
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(PLAN_DISMISSED));
  const banner: PlanBanner | null = manager
    ? planBanner(me.data?.tenant?.plan, role === 'owner', now)
    : null;
  if (!banner || pathname === '/settings/plan') return null;
  if (banner.dismissible && dismissed === banner.kind) return null;
  return (
    <div
      className={`banner banner--${banner.tone}`}
      key="plan"
      role="region"
      aria-label="Plan"
      data-testid="plan-banner"
    >
      <p className="banner__text">
        {banner.text} <Link to="/settings/plan">{banner.action}</Link>
      </p>
      {banner.dismissible && (
        <button
          type="button"
          className="banner__dismiss"
          aria-label="Dismiss"
          onClick={() => {
            sessionStorage.setItem(PLAN_DISMISSED, banner.kind);
            setDismissed(banner.kind);
          }}
        >
          <span aria-hidden="true">×</span>
        </button>
      )}
    </div>
  );
}

/** Owners and Admins, every page but Channels; dismissed until another channel degrades. */
function useDegradedBanner(role: Role | null | undefined): ReactNode {
  const manager = role === 'owner' || role === 'admin';
  const channels = useChannels({ enabled: manager });
  const { pathname } = useLocation();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const degraded = degradedChannels(channels.data);
  const text = degradedBannerText(degraded);
  if (!manager || !text || pathname === '/settings/channels') return null;
  if (degraded.every((c) => dismissed.has(c.id))) return null;
  return (
    <div
      className="banner banner--warning"
      key="degraded"
      role="region"
      aria-label="Channel problem"
    >
      <p className="banner__text">
        {text} <Link to="/settings/channels">Fix in Channels</Link>
      </p>
      <button
        type="button"
        className="banner__dismiss"
        aria-label="Dismiss"
        onClick={() => setDismissed(new Set(degraded.map((c) => c.id)))}
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}

/** Every member while a support grant is live (FEAT-063 ui-design); info, not dismissible. */
function useSupportBanner(role: Role | null | undefined): ReactNode {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: role !== undefined });
  const text = bannerText(me.data?.supportAccess);
  const { pathname } = useLocation();
  if (!text) return null;
  return (
    <div
      className="banner banner--info"
      key="support"
      role="region"
      aria-label="Support access"
      data-testid="support-banner"
    >
      <p className="banner__text">
        {text}
        {role === 'owner' && pathname !== '/settings/support-access' && (
          <>
            {' '}
            <Link to="/settings/support-access">Manage</Link>
          </>
        )}
      </p>
    </div>
  );
}

const TERMS_DISMISSED = 'kaki.terms-banner-dismissed';

/**
 * The Owner, during a material change's notice (FEAT-073 ui-design banner 5): warning,
 * dismissible for the browser session; never with the gate, which replaces the page.
 */
function useTermsBanner(role: Role | null | undefined): ReactNode {
  const owner = role === 'owner';
  const terms = useTerms(owner);
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(TERMS_DISMISSED));
  const date = owner ? bannerDate(terms.data) : null;
  if (!date || dismissed === date) return null;
  return (
    <div
      className="banner banner--warning"
      key="terms"
      role="region"
      aria-label="Updated terms"
      data-testid="terms-banner"
    >
      <p className="banner__text">
        Updated terms take effect on {formatDay(date)}. Review and accept them.{' '}
        <Link to="/settings/privacy#terms">Review terms</Link>
      </p>
      <button
        type="button"
        className="banner__dismiss"
        aria-label="Dismiss"
        onClick={() => {
          sessionStorage.setItem(TERMS_DISMISSED, date);
          setDismissed(date);
        }}
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}
