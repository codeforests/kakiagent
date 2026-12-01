import { CodeField } from './code-field.tsx';
import type { StepUpField } from './use-step-up.ts';

/** "Authenticator code" above a dialog's actions, when a step-up is due. */
export function StepUpCodeField({
  field,
  id,
  disabled,
}: {
  field: StepUpField;
  id: string;
  disabled: boolean;
}) {
  if (!field.show) return null;
  return (
    <>
      {field.locked && (
        <div className="alert alert--danger" role="alert">
          <p>{field.locked}</p>
        </div>
      )}
      <CodeField
        id={id}
        kind={field.kind}
        onKindChange={field.setKind}
        value={field.code}
        onChange={field.setCode}
        error={field.error}
        label="Authenticator code"
        help="Needed for changes to a business. Valid for 10 minutes."
        disabled={disabled || Boolean(field.locked)}
      />
    </>
  );
}
