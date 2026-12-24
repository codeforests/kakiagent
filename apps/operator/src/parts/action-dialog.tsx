import { Button, FormDialog } from '@kaki/ui';
import { useRef, type FormEvent, type ReactNode } from 'react';
import { StepUpCodeField } from './step-up-field.tsx';
import type { StepUpField } from './use-step-up.ts';

/**
 * A tenant action's dialog (ui-design SCR-OPS-003): the form, the step-up code field when
 * due, an inline error, and Cancel / the action. A bottom sheet below 640 px (FormDialog).
 */
export function ActionDialog({
  open,
  onClose,
  title,
  children,
  field,
  stepUpId,
  busy,
  submitLabel,
  busyLabel,
  danger = false,
  submitDisabled = false,
  error,
  onSubmit,
  onCloseAutoFocus,
  focusCancel = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  field: StepUpField;
  stepUpId: string;
  busy: boolean;
  submitLabel: string;
  busyLabel: string;
  danger?: boolean;
  submitDisabled?: boolean;
  error?: ReactNode;
  onSubmit: () => void;
  onCloseAutoFocus?: (e: Event) => void;
  /** First focus on Cancel: an action that can't be undone, read before it's sent (FEAT-072 D4). */
  focusCancel?: boolean;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={title}
      busy={busy}
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenAutoFocus={
        focusCancel
          ? (e) => {
              e.preventDefault();
              cancelRef.current?.focus();
            }
          : undefined
      }
    >
      <form className="dialog-stack" onSubmit={submit} noValidate>
        {children}
        <StepUpCodeField field={field} id={stepUpId} disabled={busy} />
        {error}
        <div className="kaki-dialog__actions">
          <Button
            ref={cancelRef}
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant={danger ? 'danger' : 'primary'}
            disabled={busy || submitDisabled}
            aria-busy={busy || undefined}
          >
            {busy ? busyLabel : submitLabel}
          </Button>
        </div>
      </form>
    </FormDialog>
  );
}

/** The inline "Something went wrong" for errors that aren't about the code. */
export function DialogError() {
  return (
    <div className="alert alert--danger" role="alert">
      <p>Something went wrong. Try again.</p>
    </div>
  );
}
