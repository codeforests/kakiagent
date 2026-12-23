import { sql, type Tx, type ZoneDb } from '@kaki/db';
import { personaOf, type Persona } from './assistant.js';
import { WeeklyHours, type HolidayExceptions } from './hours.js';

export {
  DEFAULT_PERSONA,
  getAssistantSettings,
  personaOf,
  saveAssistantSettings,
  SettingsConflictError,
  type AssistantPersona,
  type LocalText,
  type Persona,
  type Tone,
} from './assistant.js';

export {
  PLAN_FAIR_USE,
  PLAN_TIERS,
  planState,
  TRIAL_DAYS,
  type PlanState,
  type PlanTier,
} from './admin/plans.js';
export { ReviewIntervals, reviewIntervals, saveReviewIntervals } from './review-intervals.js';
export {
  HORIZON_DAYS,
  type ClosedReason,
  type HolidayExceptions,
  addBusinessMinutes,
  hoursOn,
  Interval,
  openStatus,
  sgDay,
  sgInstant,
  sgWeekday,
  WEEKDAYS,
  WeeklyHours,
  type OpenStatus,
  type Weekday,
} from './hours.js';
export {
  isSgPublicHoliday,
  SG_HOLIDAYS_COVER_THROUGH,
  SG_PUBLIC_HOLIDAY_LIST,
  SG_PUBLIC_HOLIDAYS,
  sgHolidaysBetween,
  type PublicHoliday,
} from './sg-holidays.js';

export interface WidgetInstall {
  tenantId: string;
  allowedOrigins: string[];
  /** `deleting` while scheduled for deletion (FEAT-010 D7): refused like `suspended`. */
  status: 'active' | 'suspended' | 'deleting';
}

/**
 * Resolves a public widget key to its tenant before any tenant context exists. It goes
 * through the `resolve_widget_key` SECURITY DEFINER function (migration 0001), which
 * returns exactly one tenant's install settings and nothing else, so the visitor role
 * never gets broad read access to `tenants` (ADR-005). FEAT-032 moves install settings
 * to the channels module.
 */
export async function resolveWidgetKey(zdb: ZoneDb, key: string): Promise<WidgetInstall | null> {
  const res = await zdb.db.execute<{
    tenant_id: string;
    allowed_origins: string[];
    status: 'active' | 'suspended' | 'deleting';
  }>(sql`select tenant_id, allowed_origins, status from resolve_widget_key(${key})`);
  const row = res.rows[0];
  return row
    ? { tenantId: row.tenant_id, allowedOrigins: row.allowed_origins, status: row.status }
    : null;
}

export interface VisitorTenantState {
  aiPaused: boolean;
  /** An operator suspended the tenant (FEAT-070 D8): the send gate closes as for `aiPaused`. */
  suspended: boolean;
  /** Scheduled for deletion (FEAT-010 D7): closes the gate like `suspended`. */
  deleting: boolean;
  businessName: string;
  gstRegistered: boolean;
  /** Reply routing policy (ADR-007 decision 1, FEAT-004 D10); its shape is llm-gateway's `RoutePolicy`. */
  routePolicy: { complexityThreshold: number; minConfidence: number; governorStep: number };
  /** Weekly opening hours (AGT-09, FEAT-023); null when not set or not valid. */
  hours: WeeklyHours | null;
  openOnPublicHolidays: boolean;
  /** The tenant's holiday exceptions within the `openStatus` horizon (FEAT-009 D4). */
  holidays: HolidayExceptions;
  /** Assistant persona and messages (AGT-08, AGT-11; FEAT-024), defaults applied. */
  persona: Persona;
}

/**
 * The current tenant's kill-switch flag and public profile values, for the visitor
 * scope (ADR-013 decision 3; FEAT-022 D10), through the `visitor_tenant_state()`
 * function (migration 0003; `suspended` since 0063). Null without a tenant context: callers treat that as
 * paused (fail closed).
 */
export async function visitorTenantState(tx: Tx): Promise<VisitorTenantState | null> {
  const res = await tx.execute<{
    ai_paused: boolean;
    business_name: string;
    gst_registered: boolean;
    route_complexity_threshold: number;
    route_min_confidence: number;
    cost_governor_step: number;
    hours: unknown;
    open_on_public_holidays: boolean;
    bot_name: string | null;
    tone: string | null;
    emoji: boolean | null;
    greeting_en: string | null;
    greeting_zh: string | null;
    disclosure_note_en: string | null;
    disclosure_note_zh: string | null;
    after_hours_en: string | null;
    after_hours_zh: string | null;
    fallback_en: string | null;
    fallback_zh: string | null;
    holidays: unknown;
    suspended: boolean;
    deleting: boolean;
  }>(
    sql`select ai_paused, business_name, gst_registered, route_complexity_threshold,
               route_min_confidence, cost_governor_step, hours, open_on_public_holidays,
               bot_name, tone, emoji, greeting_en, greeting_zh, disclosure_note_en,
               disclosure_note_zh, after_hours_en, after_hours_zh, fallback_en, fallback_zh,
               holidays, suspended, deleting
        from visitor_tenant_state()`,
  );
  const row = res.rows[0];
  return row
    ? {
        aiPaused: row.ai_paused,
        suspended: row.suspended,
        deleting: row.deleting,
        businessName: row.business_name,
        gstRegistered: row.gst_registered,
        routePolicy: {
          // `real` columns: rounded so 0.6 stays 0.6 rather than 0.6000000238.
          complexityThreshold: Math.round(Number(row.route_complexity_threshold) * 1000) / 1000,
          minConfidence: Math.round(Number(row.route_min_confidence) * 1000) / 1000,
          governorStep: Number(row.cost_governor_step),
        },
        // Invalid hours count as not set: no after-hours behaviour rather than a wrong one.
        hours: row.hours === null ? null : (WeeklyHours.safeParse(row.hours).data ?? null),
        openOnPublicHolidays: row.open_on_public_holidays,
        holidays: exceptionsOf(row.holidays),
        persona: personaOf(row),
      }
    : null;
}

/** The function's `holidays` object; anything malformed counts as no exceptions. */
function exceptionsOf(raw: unknown): HolidayExceptions {
  if (!raw || typeof raw !== 'object') return {};
  return Object.fromEntries(
    Object.entries(raw).filter(
      ([day, kind]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && (kind === 'open' || kind === 'closed'),
    ),
  ) as HolidayExceptions;
}

export {
  effectiveExceptions,
  getBusinessProfile,
  INDUSTRIES,
  InvalidProfileError,
  PROFILE_LANGUAGES,
  saveBusinessProfile,
  type BusinessProfile,
  type HolidayException,
  type Industry,
  type ProfileInput,
  type ProfileLanguage,
} from './profile.js';
export {
  INDUSTRY_TEMPLATES,
  questionKey,
  type IndustryTemplate,
  type SuggestedFaq,
} from './templates.js';
export {
  coverageSkippedTopics,
  coverageTemplate,
  setTopicSkipped,
  UnknownTopicError,
} from './coverage.js';
export {
  getProgress,
  nextStep,
  NotSkippableError,
  ONBOARDING_STEPS,
  recordStep,
  type OnboardingProgress,
  type OnboardingStep,
  type StepOutcome,
} from './onboarding.js';
export {
  goLive,
  goLiveOne,
  goLiveReadiness,
  NotReadyError,
  profileComplete,
  READINESS_KEYS,
  WarningsUnacknowledgedError,
  type Readiness,
  type ReadinessKey,
} from './readiness.js';
export {
  applyDue,
  applyNow,
  DowngradeChangedError,
  InvalidSelectionError,
  NoPendingDowngradeError,
  NotPausedError,
  OverLimitError,
  pendingDowngrade,
  previewDowngrade,
  resume,
  saveSelection,
  type OwnerActor,
} from './downgrade.js';
export { sweepPlans, type PlanSweepResult } from './plan-timers.js';
export { planView } from './plan-view.js';
