import {
  OPS_NOTE_MAX,
  PLAN_TIERS,
  SUSPEND_REASONS,
  type OpsPlanPreview,
  type OpsTenantDetail,
  type PlanTier,
  type SuspendReason,
} from '@kaki/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, errorCode, ME_KEY } from '../lib/api.ts';
import { Field } from '../lib/field.tsx';
import { describedBy } from '../lib/form.ts';
import { count, dayDate, PLAN_NAMES, REASON_TEXT } from '../lib/format.ts';
import { runWithStepUp } from '../lib/step-up.ts';
import { ActionDialog, DialogError } from '../parts/action-dialog.tsx';
import { useStepUpField } from '../parts/use-step-up.ts';

/** What a finished action tells the page: the fresh detail, or a conflict to refresh on. */
export type ActionResult =
  { kind: 'done'; detail: OpsTenantDetail; toast: string } | { kind: 'conflict' };

const PLAN_TEXT: Record<PlanTier, string> = {
  starter: 'Starter — widget + 1 channel, 100 pages, 50 files, 1,000 conversations a month',
  growth: 'Growth — all channels, 500 pages, 200 files, 3,000 conversations a month',
  pro: 'Pro — 2,000 pages, 1,000 files, webhooks, 10,000 conversations a month',
};

const CONFLICTS = new Set([
  'already_suspended',
  'not_suspended',
  'wrong_state',
  'no_pending_downgrade',
]);

/** Runs a tenant write behind step-up; a conflict goes back to the page. */
function useTenantAction<A>({
  stepUpFresh,
  run,
  onDone,
  toast,
}: {
  stepUpFresh: boolean;
  run: (args: A) => Promise<OpsTenantDetail>;
  onDone: (r: ActionResult) => void;
  toast: (d: OpsTenantDetail) => string;
}) {
  const queryClient = useQueryClient();
  const field = useStepUpField(!stepUpFresh);
  const mutation = useMutation({
    mutationFn: async (args: A) => {
      const code = field.body();
      if (code === 'invalid') return null;
      return runWithStepUp({ code, stepUp: api.stepUp, action: () => run(args) });
    },
    onSuccess: (r) => {
      if (!r) return;
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      if (r.ok) {
        void queryClient.invalidateQueries({ queryKey: ['ops-tenants'] });
        void queryClient.invalidateQueries({ queryKey: ['ops-audit'] });
        onDone({ kind: 'done', detail: r.value, toast: toast(r.value) });
      } else field.require();
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
      if (CONFLICTS.has(errorCode(err) ?? '')) onDone({ kind: 'conflict' });
      else field.handleError(err);
    },
  });
  const otherError =
    mutation.isError &&
    !field.error &&
    !field.locked &&
    !['same_plan', 'step_up_required', ...CONFLICTS].includes(errorCode(mutation.error) ?? '');
  return { field, mutation, otherError };
}

interface DialogProps {
  tenant: OpsTenantDetail;
  stepUpFresh: boolean;
  onClose: () => void;
  onDone: (r: ActionResult) => void;
  onCloseAutoFocus?: (e: Event) => void;
}

export function ChangePlanDialog({
  tenant,
  stepUpFresh,
  onClose,
  onDone,
  onCloseAutoFocus,
}: DialogProps) {
  const current = tenant.planState === 'assigned' ? tenant.plan : null;
  const [plan, setPlan] = useState<PlanTier>(tenant.plan);
  const { field, mutation, otherError } = useTenantAction<PlanTier>({
    stepUpFresh,
    run: async (p) => (await api.changePlan(tenant.id, p)).detail,
    onDone,
    toast: (d) =>
      d.pendingDowngrade
        ? `Plan change to ${PLAN_NAMES[d.pendingDowngrade.to]} scheduled for ${dayDate(d.pendingDowngrade.effectiveAt)}.`
        : `Plan changed to ${PLAN_NAMES[d.plan]}.`,
  });
  const samePlan = errorCode(mutation.error) === 'same_plan';
  // FEAT-067 ui-design SCR-OPS-003: what the picked plan would pause, and when it takes effect.
  const preview = useQuery({
    queryKey: ['ops-plan-preview', tenant.id, plan],
    queryFn: () => api.planPreview(tenant.id, plan),
    enabled: plan !== current,
    retry: false,
  });
  return (
    <ActionDialog
      open
      onClose={onClose}
      title={`Change plan for ${tenant.name}`}
      field={field}
      stepUpId="plan-code"
      busy={mutation.isPending}
      submitLabel="Change plan"
      busyLabel="Changing…"
      submitDisabled={plan === current}
      error={otherError && <DialogError />}
      onSubmit={() => mutation.mutate(plan)}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <fieldset className="radio-group" aria-describedby={samePlan ? 'plan-error' : undefined}>
        <legend className="field__label">Plan</legend>
        {PLAN_TIERS.map((p) => (
          <label key={p} className="radio">
            <input
              type="radio"
              name="plan"
              value={p}
              checked={plan === p}
              onChange={() => {
                setPlan(p);
                mutation.reset();
              }}
            />
            <span>
              {PLAN_TEXT[p]}
              {p === current && ' (current)'}
            </span>
          </label>
        ))}
        {samePlan && (
          <p className="field__error" id="plan-error">
            <span aria-hidden="true">!</span> This is already the plan.
          </p>
        )}
      </fieldset>
      {plan !== current && <PreviewNote preview={preview.data} />}
      <p className="caption">
        If the business uses more than the new plan allows, the Owner chooses what to pause. Nothing
        is deleted.
      </p>
    </ActionDialog>
  );
}

const OVER_NAME = { pages: 'pages', files: 'files', channels: 'other channels' } as const;

/** "Takes effect now." or what's over the new plan and the date (polite, as it loads). */
function PreviewNote({ preview }: { preview: OpsPlanPreview | undefined }) {
  if (!preview) return <p className="caption" aria-live="polite" />;
  if (preview.fits)
    return (
      <p className="caption" aria-live="polite" data-testid="plan-preview">
        Takes effect now.
      </p>
    );
  const over = (['pages', 'files', 'channels'] as const).flatMap((m) => {
    const o = preview.over[m];
    return o ? [`${OVER_NAME[m]} ${count(o.used)} of ${count(o.limit)}`] : [];
  });
  return (
    <div className="alert alert--warning" aria-live="polite" data-testid="plan-preview">
      <p>
        Over the {PLAN_NAMES[preview.plan]} limits: {over.join(', ')}. The change takes effect on{' '}
        {dayDate(preview.effectiveAt)}; the Owner chooses what pauses.
      </p>
    </div>
  );
}

/** Cancels a pending plan change, behind step-up (FEAT-067 ui-design SCR-OPS-003 `PlanCard`). */
export function CancelPlanChangeDialog({
  tenant,
  stepUpFresh,
  onClose,
  onDone,
  onCloseAutoFocus,
}: DialogProps) {
  const pending = tenant.pendingDowngrade;
  const { field, mutation, otherError } = useTenantAction<void>({
    stepUpFresh,
    run: () => api.cancelPendingPlan(tenant.id),
    onDone,
    toast: () => 'Plan change cancelled.',
  });
  return (
    <ActionDialog
      open
      onClose={onClose}
      title="Cancel the plan change?"
      field={field}
      stepUpId="cancel-plan-code"
      busy={mutation.isPending}
      submitLabel="Cancel plan change"
      busyLabel="Cancelling…"
      danger
      error={otherError && <DialogError />}
      onSubmit={() => mutation.mutate()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <p>
        {tenant.name} stays on {PLAN_NAMES[tenant.plan]}
        {pending ? ` instead of changing to ${PLAN_NAMES[pending.to]}` : ''}.
      </p>
    </ActionDialog>
  );
}

const CONSEQUENCES =
  "Suspending stops the AI on every channel, turns the widget off and blocks the team's dashboard. Messages still arrive and nothing is deleted.";

export function SuspendDialog({
  tenant,
  stepUpFresh,
  onClose,
  onDone,
  onCloseAutoFocus,
}: DialogProps) {
  const [reason, setReason] = useState<SuspendReason | ''>('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const { field, mutation, otherError } = useTenantAction<SuspendReason>({
    stepUpFresh,
    run: (r) => api.suspend(tenant.id, r, note.trim() || undefined),
    onDone,
    toast: (d) => `${d.name} is suspended.`,
  });
  return (
    <ActionDialog
      open
      onClose={onClose}
      title={`Suspend ${tenant.name}?`}
      field={field}
      stepUpId="suspend-code"
      busy={mutation.isPending}
      submitLabel="Suspend business"
      busyLabel="Suspending…"
      danger
      error={otherError && <DialogError />}
      onSubmit={() => {
        if (!reason) {
          setReasonError('Choose a reason.');
          document.getElementById('suspend-reason')?.focus();
          return;
        }
        mutation.mutate(reason);
      }}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <Field id="suspend-reason" label="Reason" error={reasonError ?? undefined}>
        <select
          id="suspend-reason"
          className="input"
          required
          value={reason}
          onChange={(e) => {
            setReason(e.target.value as SuspendReason);
            setReasonError(null);
          }}
          aria-invalid={reasonError ? true : undefined}
          aria-describedby={describedBy('suspend-reason', reasonError)}
        >
          <option value="">Choose a reason</option>
          {SUSPEND_REASONS.map((r) => (
            <option key={r} value={r}>
              {REASON_TEXT[r]}
            </option>
          ))}
        </select>
      </Field>
      <NoteField id="suspend-note" value={note} onChange={setNote} />
      <p className="kaki-dialog__body">{CONSEQUENCES}</p>
    </ActionDialog>
  );
}

export function UnsuspendDialog({
  tenant,
  stepUpFresh,
  onClose,
  onDone,
  onCloseAutoFocus,
}: DialogProps) {
  const [note, setNote] = useState('');
  const { field, mutation, otherError } = useTenantAction<void>({
    stepUpFresh,
    run: () => api.unsuspend(tenant.id, note.trim() || undefined),
    onDone,
    toast: (d) => `${d.name} is active again.`,
  });
  return (
    <ActionDialog
      open
      onClose={onClose}
      title={`Unsuspend ${tenant.name}?`}
      field={field}
      stepUpId="unsuspend-code"
      busy={mutation.isPending}
      submitLabel="Unsuspend"
      busyLabel="Unsuspending…"
      error={otherError && <DialogError />}
      onSubmit={() => mutation.mutate()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <p className="kaki-dialog__body">
        The AI, widget and dashboard come back as they were before the suspension.
      </p>
      <NoteField id="unsuspend-note" value={note} onChange={setNote} />
    </ActionDialog>
  );
}

/** "Note for operators" (optional, ≤ 500, live count). */
function NoteField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <Field
      id={id}
      label="Note for operators (optional)"
      help="Only operators see this. Don't include personal data."
    >
      <textarea
        id={id}
        className="input input--area"
        maxLength={OPS_NOTE_MAX}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-help ${id}-count`}
      />
      <p className="field__counter" id={`${id}-count`}>
        {value.length}/{OPS_NOTE_MAX}
      </p>
    </Field>
  );
}
