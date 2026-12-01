import { Button } from '@kaki/ui';
import type { Ref } from 'react';
import type { CodeKind } from '../lib/codes.ts';
import { Field } from '../lib/field.tsx';
import { describedBy } from '../lib/form.ts';

/**
 * The single authenticator-code input (ui-design SCR-OPS-001; never six boxes), with the
 * "Use a recovery code instead" swap. Used by the challenge, enrolment and step-up.
 */
export function CodeField({
  id,
  kind,
  onKindChange,
  value,
  onChange,
  error,
  help,
  disabled = false,
  label = '6-digit code',
  allowRecovery = true,
  inputRef,
}: {
  id: string;
  kind: CodeKind;
  onKindChange?: (kind: CodeKind) => void;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  help?: string;
  disabled?: boolean;
  label?: string;
  allowRecovery?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const totp = kind === 'totp';
  return (
    <div className="code-field">
      <Field id={id} label={totp ? label : 'Recovery code'} error={error ?? undefined} help={help}>
        {totp ? (
          <input
            ref={inputRef}
            id={id}
            className="input code-input"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy(id, error, Boolean(help))}
          />
        ) : (
          <input
            ref={inputRef}
            id={id}
            className="input code-input code-input--recovery"
            type="text"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            required
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy(id, error, Boolean(help))}
          />
        )}
      </Field>
      {allowRecovery && onKindChange && (
        <Button
          type="button"
          variant="ghost"
          className="code-field__swap"
          disabled={disabled}
          onClick={() => {
            onChange('');
            onKindChange(totp ? 'recovery' : 'totp');
          }}
        >
          {totp ? 'Use a recovery code instead' : 'Use your authenticator app instead'}
        </Button>
      )}
    </div>
  );
}
