import { Button } from '@kaki/ui';
import { useState } from 'react';
import { downloadRecoveryCodes } from '../lib/codes.ts';
import { CopyButton } from './copy-button.tsx';

/**
 * "Save your recovery codes" (SCR-OPS-001, after enrolment and after regenerating): the
 * ten codes, Copy and Download, and a required "I've saved these codes" before going on.
 */
export function RecoveryCodesView({
  codes,
  email,
  continueLabel,
  onContinue,
  headingLevel = 1,
}: {
  codes: string[];
  email: string;
  continueLabel: string;
  onContinue: () => void;
  headingLevel?: 1 | 2;
}) {
  const [saved, setSaved] = useState(false);
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  return (
    <>
      <Heading className={headingLevel === 1 ? 'page-title' : 'section-title'}>
        Save your recovery codes
      </Heading>
      <p className="auth__body">
        Each code works once if you lose your authenticator. We won&apos;t show them again.
      </p>
      <ul className="recovery-codes" aria-label="Recovery codes">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="recovery-codes__actions">
        <CopyButton text={codes.join('\n')} label="Copy codes" />
        <Button
          type="button"
          variant="secondary"
          onClick={() => downloadRecoveryCodes(codes, email)}
        >
          Download .txt
        </Button>
      </div>
      <label className="checkbox field--check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        I&apos;ve saved these codes
      </label>
      <Button type="button" disabled={!saved} onClick={onContinue}>
        {continueLabel}
      </Button>
    </>
  );
}
