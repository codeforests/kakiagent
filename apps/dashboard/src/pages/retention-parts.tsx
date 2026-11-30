import type { RetentionMonths, RetentionSettings } from '@kaki/contracts';
import { Button, ConfirmDialog, ErrorState, MetaGrid } from '@kaki/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api } from '../lib/api.ts';
import { Field } from '../lib/field.tsx';
import { describedBy } from '../lib/form.ts';
import { ReauthCancelled, useReauthGuard } from '../lib/reauth.ts';
import {
  confirmText,
  isShorter,
  lastRunText,
  nextRunText,
  PERIOD_OPTIONS,
  RETENTION_KEY,
  sameRetention,
  saveFailureOf,
  useRetention,
  useRetentionPreview,
  type RetentionDraft,
} from '../lib/retention.ts';

const draftOf = (s: RetentionSettings): RetentionDraft => ({
  conversationMonths: s.conversationMonths,
  leadMonths: s.leadMonths,
});

/**
 * SCR-APP-047 "How long we keep data" (GOV-06; FEAT-059 ui-design): two periods, the last and
 * next clean-up, and a confirm with counts plus a fresh sign-in when a period gets shorter.
 * Loads on its own so a failure here doesn't hide the rest of the page.
 */
export function RetentionCard({ onToast }: { onToast: (message: string) => void }) {
  const query = useRetention();
  return (
    <section
      className="card stack"
      id="retention"
      aria-labelledby="retention-title"
      aria-busy={query.isPending || undefined}
      data-testid="privacy-retention"
    >
      <div className="retention-head">
        <h2 className="section-title" id="retention-title">
          How long we keep data
        </h2>
        {query.data?.version === 0 && <span className="chip chip--neutral">Default</span>}
      </div>
      <p className="privacy-lede">
        We delete old data automatically every night. Choose how long to keep it.
      </p>
      {query.isPending ? (
        <div className="retention-fields">
          <div className="skeleton-field" />
          <div className="skeleton-field" />
        </div>
      ) : query.isError ? (
        <ErrorState
          title="We couldn't load your retention settings."
          action={
            <Button variant="secondary" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <RetentionForm
          key={query.data.version}
          data={query.data}
          onReload={() => void query.refetch()}
          onToast={onToast}
        />
      )}
    </section>
  );
}

function RetentionForm({
  data,
  onReload,
  onToast,
}: {
  data: RetentionSettings;
  onReload: () => void;
  onToast: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const { guard } = useReauthGuard();
  const saved = draftOf(data);
  const [draft, setDraft] = useState<RetentionDraft>(saved);
  const [confirming, setConfirming] = useState(false);
  const saveRef = useRef<HTMLButtonElement>(null);
  const shorter = isShorter(saved, draft);
  const preview = useRetentionPreview(draft, confirming);

  const save = useMutation({
    mutationFn: () => {
      const put = () => api.saveRetention({ version: data.version, ...draft });
      return shorter ? guard(put) : put();
    },
    onSuccess: (res) => {
      setConfirming(false);
      onToast(
        shorter ? 'Retention saved. Older data will be deleted tonight.' : 'Retention saved.',
      );
      queryClient.setQueryData(RETENTION_KEY, res);
    },
    onError: (err) => {
      if (err instanceof ReauthCancelled) return;
      setConfirming(false);
    },
  });
  const failure =
    save.error && !(save.error instanceof ReauthCancelled) ? saveFailureOf(save.error) : null;
  const busy = save.isPending;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (sameRetention(saved, draft) || busy) return;
    save.reset();
    if (shorter) setConfirming(true);
    else save.mutate();
  }

  const select = (key: keyof RetentionDraft, label: string, help: string) => {
    const id = `retention-${key}`;
    return (
      <Field id={id} label={label} help={help}>
        <select
          id={id}
          className="input"
          value={draft[key]}
          disabled={busy}
          onChange={(e) =>
            setDraft((d) => ({ ...d, [key]: Number(e.target.value) as RetentionMonths }))
          }
          aria-describedby={describedBy(id, undefined, true)}
        >
          {PERIOD_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
    );
  };

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <div className="retention-fields">
        {select(
          'conversationMonths',
          'Conversations and attachments',
          'Deleted this long after the last message.',
        )}
        {select(
          'leadMonths',
          'Leads',
          'Deleted this long after the last activity on the lead or a chat with the person.',
        )}
      </div>
      <MetaGrid
        items={[
          { label: 'Last clean-up', value: lastRunText(data.lastRun), testId: 'retention-last' },
          { label: 'Next clean-up', value: nextRunText(data), testId: 'retention-next' },
        ]}
      />
      <p className="privacy-lede">
        People with an open data request are kept until the request is closed. Backups clear within
        35 days.
      </p>
      {failure === 'reload' && (
        <div className="alert alert--danger" role="alert">
          <p>Someone else changed this. Reload to see their version.</p>
          <Button type="button" variant="secondary" onClick={onReload}>
            Reload
          </Button>
        </div>
      )}
      {failure === 'retry' && (
        <div className="alert alert--danger" role="alert">
          <p>We couldn't save. Check your connection and try again.</p>
        </div>
      )}
      <div className="privacy-form__actions">
        <Button
          ref={saveRef}
          type="submit"
          disabled={sameRetention(saved, draft) && !busy}
          aria-busy={busy || undefined}
        >
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open) setConfirming(false);
        }}
        title="Delete older data tonight?"
        confirmLabel="Shorten and delete"
        confirmVariant="danger"
        confirmDisabled={preview.isPending}
        busy={busy}
        busyLabel="Saving…"
        onConfirm={() => save.mutate()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          saveRef.current?.focus();
        }}
      >
        <p data-testid="retention-confirm-body">
          {preview.isPending
            ? 'Counting what would be deleted…'
            : confirmText(preview.isError ? null : preview.data)}
        </p>
      </ConfirmDialog>
    </form>
  );
}
