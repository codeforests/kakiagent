import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

/** Form and feedback helpers (design.md §4.2, §4.3), after the dashboard's. */

export const describedBy = (id: string, error?: string | null, help?: boolean) =>
  [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;

export interface Toast {
  text: string;
  tone?: 'info' | 'warning';
}

/** The toast (design.md §4.3): `role="status"`, gone after 5 s. Router state `{ toast }` seeds it. */
export function useToast() {
  const location = useLocation();
  const navigate = useNavigate();
  const incoming = (location.state as { toast?: Toast } | null)?.toast ?? null;
  const [toast, setToast] = useState<Toast | null>(incoming);
  const [seenKey, setSeenKey] = useState(location.key);
  if (seenKey !== location.key) {
    setSeenKey(location.key);
    if (incoming) setToast(incoming);
  }
  useEffect(() => {
    if (!toast) return;
    // Drop the router state so a reload doesn't show the toast again.
    if ((location.state as { toast?: Toast } | null)?.toast)
      void navigate(location.pathname + location.search, { replace: true, state: null });
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast, navigate, location.pathname, location.search, location.state]);
  return [toast, setToast] as const;
}
