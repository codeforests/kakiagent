import { Button } from '@kaki/ui';
import { useState } from 'react';

/** Copies `text` and announces "Copied" in a live region next to the button. */
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [status, setStatus] = useState('');
  return (
    <span className="copy-button">
      <Button
        type="button"
        variant="secondary"
        onClick={() => {
          void navigator.clipboard
            .writeText(text)
            .then(() => setStatus('Copied'))
            .catch(() => setStatus("Couldn't copy. Select the text instead."));
          setTimeout(() => setStatus(''), 4000);
        }}
      >
        {label}
      </Button>
      <span className="copy-button__status" role="status">
        {status}
      </span>
    </span>
  );
}
