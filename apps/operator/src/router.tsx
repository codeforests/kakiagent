import { EmptyState } from '@kaki/ui';
import { createBrowserRouter, Navigate } from 'react-router';
import {
  SupportConversation,
  SupportIndex,
  SupportKnowledge,
  SupportLayout,
} from './pages/support.tsx';
import { TenantPage } from './pages/tenant.tsx';
import { TenantsPage } from './pages/tenants.tsx';
import { AlertsPage } from './pages/alerts.tsx';
import { AuditPage } from './pages/audit.tsx';
import { IncidentPage } from './pages/incident.tsx';
import { IncidentsPage } from './pages/incidents.tsx';
import { LegalPage } from './pages/legal.tsx';
import { LegalVersionPage } from './pages/legal-version.tsx';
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
      { path: '/tenants', element: <TenantsPage /> },
      { path: '/tenants/:id', element: <TenantPage /> },
      {
        path: '/tenants/:id/support',
        element: <SupportLayout />,
        children: [
          { index: true, element: <SupportIndex /> },
          { path: 'knowledge', element: <SupportKnowledge /> },
          { path: 'conversations/:cid', element: <SupportConversation /> },
        ],
      },
      { path: '/alerts', element: <AlertsPage /> },
      { path: '/incidents', element: <IncidentsPage /> },
      { path: '/incidents/:id', element: <IncidentPage /> },
      { path: '/legal', element: <LegalPage /> },
      { path: '/legal/versions/:id', element: <LegalVersionPage /> },
      { path: '/audit', element: <AuditPage /> },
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
