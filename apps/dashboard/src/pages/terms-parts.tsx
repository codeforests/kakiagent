import type { TermsStatus } from '@kaki/contracts';
import { Button } from '@kaki/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { formatDay } from '../lib/privacy.ts';
import {
  TERMS_CHANGED_TEXT,
  TERMS_KEY,
  acceptBodyOf,
  acceptLabel,
  isTermsChanged,
  readHref,
  toAcceptOf,
  useAcceptTerms,
} from '../lib/terms.ts';

/** "Read Terms of Service 2027-01-25" in a new tab, named so the tab change is announced. */
export function ReadLink({
  document,
  title,
  version,
}: {
  document: string;
  title: string;
  version: string;
}) {
  return (
    <a href={readHref(document, version)} target="_blank" rel="noopener">
      Read {title} {version}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** The documents to accept: title, version, date, summary and the Read link. */
export function TermsToAcceptList({ terms }: { terms: TermsStatus | undefined }) {
  return (
    <ul className="terms-accept-list">
      {toAcceptOf(terms).map((d) => (
        <li key={d.document}>
          <p className="terms-accept-list__title">
            {d.title} version {d.toAccept.version}, takes effect {formatDay(d.toAccept.effectiveOn)}
          </p>
          <p>{d.toAccept.summary}</p>
          <ReadLink document={d.document} title={d.title} version={d.toAccept.version} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The accept form shared by the Review and accept dialog and the gate (ui-design): a
 * required checkbox, the error after a submit attempt only, `terms_changed` refreshes the list.
 */
export function AcceptTermsForm({
  terms,
  idPrefix,
  submitLabel,
  secondary,
  onAccepted,
  busyChange,
}: {
  terms: TermsStatus | undefined;
  idPrefix: string;
  submitLabel: string;
  secondary: ReactNode;
  onAccepted: () => void;
  busyChange?: (busy: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const accept = useAcceptTerms();
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const boxId = `${idPrefix}-agree`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!checked) {
      setError('Tick the box to accept.');
      document.getElementById(boxId)?.focus();
      return;
    }
    setError(null);
    setChanged(false);
    busyChange?.(true);
    accept.mutate(acceptBodyOf(terms), {
      onSuccess: () => onAccepted(),
      onError: (err) => {
        if (isTermsChanged(err)) {
          setChanged(true);
          setChecked(false);
          void queryClient.invalidateQueries({ queryKey: TERMS_KEY });
          void queryClient.invalidateQueries({ queryKey: ['privacy-settings'] });
        }
      },
      onSettled: () => busyChange?.(false),
    });
  };
  const busy = accept.isPending;
  return (
    <form className="stack" onSubmit={submit} noValidate>
      {changed && (
        <div className="alert alert--warning" role="alert">
          <p>{TERMS_CHANGED_TEXT}</p>
        </div>
      )}
      <TermsToAcceptList terms={terms} />
      <div className="field">
        <label className="checkbox" htmlFor={boxId}>
          <input
            id={boxId}
            type="checkbox"
            checked={checked}
            required
            disabled={busy}
            aria-invalid={!!error || undefined}
            aria-describedby={error ? `${boxId}-error` : undefined}
            onChange={(e) => setChecked(e.target.checked)}
          />
          <span>{acceptLabel(terms)}</span>
        </label>
        {error && (
          <p className="field__error" id={`${boxId}-error`}>
            <span aria-hidden="true">!</span> {error}
          </p>
        )}
      </div>
      {accept.isError && !changed && (
        <div className="alert alert--danger" role="alert">
          <p>We couldn&apos;t save your acceptance. Try again.</p>
        </div>
      )}
      <div className="kaki-dialog__actions">
        {secondary}
        <Button type="submit" disabled={busy} aria-busy={busy || undefined}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
