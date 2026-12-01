import { EmptyState } from '@kaki/ui';
import { createBrowserRouter, Navigate } from 'react-router';
import { SignInPage } from './pages/sign-in.tsx';
import { TwoStepSetupPage } from './pages/two-step-setup.tsx';
import { TwoStepPage } from './pages/two-step.tsx';
import { VerifyPage } from './pages/verify.tsx';
import { OperatorShell } from './shell.tsx';

/** Operator console routes (FEAT-070 §5.6). */
export const router = createBrowserRouter([
  { path: '/sign-in', element: <SignInPage /> },
  { path: '/verify', element: <VerifyPage /> },
  { path: '/two-step', element: <TwoStepPage /> },
  { path: '/two-step/setup', element: <TwoStepSetupPage /> },
  {
    element: <OperatorShell />,
    children: [
      { index: true, element: <Navigate to="/tenants" replace /> },
      {
        path: '/tenants',
        element: (
          <main id="main" className="ops__main">
            <h1 className="page-title">Tenants</h1>
          </main>
        ),
      },
      {
        path: '*',
        element: (
          <main id="main" className="ops__main">
            <EmptyState title="Page not found">This page doesn&apos;t exist.</EmptyState>
          </main>
        ),
      },
    ],
  },
]);
