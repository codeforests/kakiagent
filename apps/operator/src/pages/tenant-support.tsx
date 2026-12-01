import type { OpsTenantDetail } from '@kaki/contracts';
import { Button, MetaGrid } from '@kaki/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, ME_KEY } from '../lib/api.ts';
import { dateTime } from '../lib/format.ts';
import { runWithStepUp } from '../lib/step-up.ts';
import { areasText, openConflictText, supportCardState } from '../lib/support.ts';
import { ActionDialog, DialogError } from '../parts/action-dialog.tsx';
import { useStepUpField } from '../parts/use-step-up.ts';

/**
 * SCR-OPS-003's Support access card (FEAT-063 ui-design): the live grant, and "Open support
 * session" behind step-up (a dialog only when the step-up is stale or refused).
 */
export function SupportCard({ t, stepUpFresh }: { t: OpsTenantDetail; stepUpFresh: boolean }) {
  const state = supportCardState(t);
  const grant = t.support?.grant ?? null;
  const [dialog, setDialog] = useState(false);
  const support = `/tenants/${t.id}/support`;
  return (
    <section className="card" aria-labelledby="support-title" data-testid="ops-support-card">
      <h2 className="section-title" id="support-title">
        Support access
      </h2>
      {!grant ? (
        <p>No support access. The Owner grants it from Settings → Support access.</p>
      ) : (
        <>
          <MetaGrid
            items={[
              {
                label: 'Can see',
                value: areasText(grant.areas).replace(/^./, (c) => c.toUpperCase()),
              },
              { label: 'Ends', value: dateTime(grant.expiresAt) },
              { label: 'Granted by', value: grant.grantedByName ?? 'A former member' },
              { label: 'Used by', value: grant.operator?.name ?? 'Not used yet' },
            ]}
          />
          {state.kind === 'mine' ? (
            <Button asChild>
              <Link to={support}>Return to support session</Link>
            </Button>
          ) : state.kind === 'suspended' ? (
            <p>Not available while the account is suspended.</p>
          ) : state.kind === 'in_use' ? (
            <p>In use by {state.by}.</p>
          ) : (
            <OpenSession
              t={t}
              stepUpFresh={stepUpFresh}
              dialog={dialog}
              setDialog={setDialog}
              to={support}
            />
          )}
        </>
      )}
    </section>
  );
}

function OpenSession({
  t,
  stepUpFresh,
  dialog,
  setDialog,
  to,
}: {
  t: OpsTenantDetail;
  stepUpFresh: boolean;
  dialog: boolean;
  setDialog: (o: boolean) => void;
  to: string;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useStepUpField(!stepUpFresh);
  const [conflict, setConflict] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: async () => {
      const code = field.body();
      if (code === 'invalid') return null;
      return runWithStepUp({ code, stepUp: api.stepUp, action: () => api.startSupport(t.id) });
    },
    onSuccess: (r) => {
      if (!r) return;
      void qc.invalidateQueries({ queryKey: ME_KEY });
      if (r.ok) {
        void qc.invalidateQueries({ queryKey: ['ops-tenant', t.id] });
        setDialog(false);
        void navigate(to);
      } else {
        field.require();
        setDialog(true);
      }
    },
    onError: (err) => {
      void qc.invalidateQueries({ queryKey: ME_KEY });
      const text = openConflictText(err);
      if (text) {
        setConflict(text);
        setDialog(false);
        void qc.invalidateQueries({ queryKey: ['ops-tenant', t.id] });
        return;
      }
      field.handleError(err);
    },
  });
  const otherError =
    start.isError &&
    !field.error &&
    !field.locked &&
    !openConflictText(start.error) &&
    !['step_up_required'].includes((start.error as { code?: string }).code ?? '');

  return (
    <>
      {conflict && (
        <div className="alert alert--info" role="status">
          <p>{conflict}</p>
        </div>
      )}
      {!dialog && otherError && <DialogError />}
      <Button
        ref={trigger}
        disabled={start.isPending && !dialog}
        aria-busy={(start.isPending && !dialog) || undefined}
        onClick={() => {
          setConflict(null);
          start.reset();
          field.reset(!stepUpFresh);
          if (stepUpFresh) start.mutate();
          else setDialog(true);
        }}
      >
        {start.isPending && !dialog ? 'Opening…' : 'Open support session'}
      </Button>
      <ActionDialog
        open={dialog}
        onClose={() => setDialog(false)}
        title={`Open support session for ${t.name}`}
        field={field}
        stepUpId="support-code"
        busy={start.isPending}
        submitLabel="Open session"
        busyLabel="Opening…"
        error={otherError && <DialogError />}
        onSubmit={() => start.mutate()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          trigger.current?.focus();
        }}
      >
        <p>Everything you open is recorded and shown to the business.</p>
      </ActionDialog>
    </>
  );
}
