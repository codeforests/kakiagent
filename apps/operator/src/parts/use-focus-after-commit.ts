import { useEffect, useRef, useState } from 'react';

/**
 * Focus an element once React has committed the render that mounts it. A
 * requestAnimationFrame straight after a state change can run before that commit (seen in
 * Firefox), finding the ref still null; an effect runs after every commit, and keeps the
 * request until the target exists.
 */
export function useFocusAfterCommit() {
  const pending = useRef<(() => HTMLElement | null) | null>(null);
  const [, bump] = useState(0);
  useEffect(() => {
    const target = pending.current?.();
    if (target) {
      pending.current = null;
      target.focus();
    }
  });
  return (target: () => HTMLElement | null) => {
    pending.current = target;
    // Make sure a commit follows even if nothing else changed state.
    bump((n) => n + 1);
  };
}
