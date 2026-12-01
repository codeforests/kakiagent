import '@kaki/ui/fonts.css';
import '@kaki/design-tokens/tokens.css';
import '@kaki/ui/styles.css';
import './app.css';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { authRedirect } from './lib/auth-route.ts';
import { router } from './router.tsx';

/**
 * Where a failed request sends the operator (ui-design Shell, SCR-OPS-001): no session to
 * sign-in, an ended one to sign-in with "Your session ended", a session owing its code to
 * the challenge. The first `expired` clears the cookie, so requests still in flight come
 * back `unauthenticated`: they must not drop the "session ended" note.
 */
let sessionEnded = false;
router.subscribe(({ location }) => {
  if (location.pathname !== '/sign-in') sessionEnded = false;
});

function routeAuthError(err: Error) {
  const to = authRedirect(err);
  if (!to) return;
  if (to.path === '/sign-in' && !to.ended && sessionEnded) return;
  if (to.ended) sessionEnded = true;
  if (location.pathname === to.path) return;
  queryClient.clear();
  void router.navigate(to.path, { replace: true, state: to.ended ? { ended: true } : null });
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: routeAuthError }),
  mutationCache: new MutationCache({ onError: routeAuthError }),
  defaultOptions: {
    queries: {
      retry: (n, err) => authRedirect(err) === null && n < 1,
      refetchOnWindowFocus: false,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
