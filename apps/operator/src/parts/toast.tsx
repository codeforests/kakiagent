import type { Toast } from '../lib/form.ts';

/** design.md §4.3 toast; the live region stays mounted so the text is announced. */
export function ToastRegion({ toast }: { toast: Toast | null }) {
  return (
    <div role="status" aria-live="polite">
      {toast && (
        <div className={`toast${toast.tone === 'warning' ? ' toast--warning' : ''}`}>
          <p>{toast.text}</p>
        </div>
      )}
    </div>
  );
}
