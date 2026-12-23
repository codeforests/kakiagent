import { ApprovalPage } from './pages/approval.tsx';
import { ApprovalsPage } from './pages/approvals.tsx';
import { createBrowserRouter } from 'react-router';
import { AccountPage } from './pages/account.tsx';
import { NotificationsPage } from './pages/notifications.tsx';
import { AssistantPage } from './pages/assistant.tsx';
import { BusinessProfilePage, SetupProfilePage } from './pages/business-profile.tsx';
import { AddWebsitePage, SetupSourcesPage } from './pages/add-website.tsx';
import { InvitePage } from './pages/invite.tsx';
import { ApprovalLinkPage } from './pages/approval-link.tsx';
import { Placeholder } from './pages/placeholder.tsx';
import { CoachPage, SetupTestPage } from './pages/coach.tsx';
import { ConflictsPage } from './pages/conflicts.tsx';
import { ReplayPage, ReplayPickPage } from './pages/replay.tsx';
import { CorrectionPage } from './pages/correction.tsx';
import { CorrectionsPage } from './pages/corrections.tsx';
import { ReviewPage, SetupReviewPage } from './pages/review.tsx';
import { SourcePage } from './pages/source.tsx';
import { SourcesPage } from './pages/sources.tsx';
import { FactPage } from './pages/fact.tsx';
import { CoveragePage } from './pages/coverage.tsx';
import { FactsPage } from './pages/facts.tsx';
import { HomePage } from './pages/home.tsx';
import { InboxPage } from './pages/inbox.tsx';
import { LegalPage } from './pages/legal.tsx';
import { ChannelsPage } from './pages/channels.tsx';
import { EmailChannelPage } from './pages/email-channel.tsx';
import { TelegramChannelPage } from './pages/telegram-channel.tsx';
import { PrivacyPage } from './pages/privacy.tsx';
import { DataRequestsPage } from './pages/data-requests.tsx';
import { DataRequestPage } from './pages/data-request.tsx';
import { LeadsSettingsPage } from './pages/leads-settings.tsx';
import { AuditPage } from './pages/audit.tsx';
import { ExportPage } from './pages/export.tsx';
import { SupportAccessPage } from './pages/support-access.tsx';
import { OwnershipPage } from './pages/ownership.tsx';
import { PlanPage } from './pages/plan.tsx';
import { OwnershipAcceptPage } from './pages/ownership-accept.tsx';
import { LeadsPage } from './pages/leads.tsx';
import { LeadPage } from './pages/lead.tsx';
import { ContactPage } from './pages/contact.tsx';
import { RulesPage } from './pages/rules.tsx';
import { SettingsPage } from './pages/settings.tsx';
import { SetupRulesPage } from './pages/setup-rules.tsx';
import { SignInPage } from './pages/sign-in.tsx';
import { TeamPage } from './pages/team.tsx';
import { TwoStepPage } from './pages/two-step.tsx';
import { TwoStepSetupPage } from './pages/two-step-setup.tsx';
import { NoPermission, NotFound, SessionExpired } from './pages/system.tsx';
import { VerifyPage } from './pages/verify.tsx';
import { VerifyEmailPage } from './pages/verify-email.tsx';
import { WelcomePage } from './pages/welcome.tsx';
import { SetupWebsitePage, WidgetSettingsPage } from './pages/widget.tsx';
import { AppShell } from './shell/app-shell.tsx';
import { MorePage } from './shell/more.tsx';
import { SetupLayout } from './shell/wizard-header.tsx';
import { GoLivePage } from './pages/go-live.tsx';

/**
 * Routes. Sections not yet built render a placeholder naming the feature that
 * builds them (plan §4). System pages are SCR-APP-059.
 */
export const router = createBrowserRouter([
  // Outside the shell (FEAT-005): sign-in, the emailed link, workspace creation.
  { path: '/sign-in', element: <SignInPage /> },
  { path: '/auth/verify', element: <VerifyPage /> },
  { path: '/welcome', element: <WelcomePage /> },
  { path: '/legal/:document', element: <LegalPage /> },
  { path: '/session-expired', element: <SessionExpired /> },
  // Accept an invitation (FEAT-007, SCR-APP-004): signed in or not.
  { path: '/invite', element: <InvitePage /> },
  // FEAT-056: the signed approval link's landing, outside the shell.
  { path: '/approve', element: <ApprovalLinkPage /> },
  // Confirm a new email address (FEAT-008, SCR-APP-055): signed in or not.
  { path: '/verify-email', element: <VerifyEmailPage /> },
  // Two-step verification (FEAT-006, SCR-APP-005): the challenge and enrolment.
  { path: '/two-step', element: <TwoStepPage /> },
  { path: '/two-step/setup', element: <TwoStepSetupPage /> },
  // The setup wizard (UC-03; FEAT-035): the focused shell, the step header and footer.
  {
    path: '/setup',
    element: <AppShell focused />,
    children: [
      {
        element: <SetupLayout />,
        children: [
          // SCR-APP-006 profile (FEAT-009), -007 sources (FEAT-012), -008 review (FEAT-013),
          // -009 rules and privacy (FEAT-058, -054), -010 test (FEAT-027), -011 website
          // (FEAT-032), -012 go live (FEAT-035).
          { index: true, element: <SetupProfilePage /> },
          { path: 'sources', element: <SetupSourcesPage /> },
          { path: 'review', element: <SetupReviewPage /> },
          { path: 'rules', element: <SetupRulesPage /> },
          { path: 'test', element: <SetupTestPage /> },
          { path: 'website', element: <SetupWebsitePage /> },
          { path: 'go-live', element: <GoLivePage /> },
        ],
      },
    ],
  },
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'inbox', element: <InboxPage /> },
      { path: 'inbox/:conversationId', element: <InboxPage /> },
      { path: 'approvals', element: <ApprovalsPage /> },
      { path: 'approvals/:id', element: <ApprovalPage /> },
      // Review → Facts (FEAT-013), Conflicts (FEAT-014), Corrections (FEAT-018).
      { path: 'review', element: <ReviewPage /> },
      { path: 'review/conflicts', element: <ConflictsPage /> },
      { path: 'review/corrections', element: <CorrectionsPage /> },
      { path: 'review/corrections/:id', element: <CorrectionPage /> },
      // Knowledge → Facts (FEAT-022, FEAT-011), Sources (FEAT-012) and Coverage (FEAT-019).
      { path: 'knowledge', element: <FactsPage /> },
      { path: 'knowledge/sources', element: <SourcesPage /> },
      { path: 'knowledge/coverage', element: <CoveragePage /> },
      { path: 'knowledge/sources/new', element: <AddWebsitePage /> },
      { path: 'knowledge/sources/:id', element: <SourcePage /> },
      { path: 'knowledge/facts/new', element: <FactPage /> },
      { path: 'knowledge/facts/:id', element: <FactPage /> },
      // Coach (FEAT-027, SCR-APP-030).
      { path: 'coach', element: <CoachPage /> },
      // Replay a conversation (FEAT-028, SCR-APP-031).
      { path: 'coach/replay', element: <ReplayPickPage /> },
      { path: 'coach/replay/:id', element: <ReplayPage /> },
      // Leads list and lead detail (SCR-APP-032, -033; FEAT-050).
      { path: 'leads', element: <LeadsPage /> },
      { path: 'leads/:leadId', element: <LeadPage /> },
      // Contact, verified merge and undo (SCR-APP-016; FEAT-039).
      { path: 'contacts/:contactId', element: <ContactPage /> },
      { path: 'insights', element: <Placeholder title="Insights" feature="FEAT-066" /> },
      // Settings index and Assistant (FEAT-024), Business profile (FEAT-009); the other
      // sections link as they are built.
      { path: 'settings', element: <SettingsPage /> },
      { path: 'settings/assistant', element: <AssistantPage /> },
      { path: 'settings/business-profile', element: <BusinessProfilePage /> },
      { path: 'settings/privacy', element: <PrivacyPage /> },
      // FEAT-061: SCR-APP-048 and SCR-APP-049 (Owner and Admin).
      { path: 'settings/privacy/requests', element: <DataRequestsPage /> },
      { path: 'settings/privacy/requests/:id', element: <DataRequestPage /> },
      { path: 'settings/rules', element: <RulesPage /> },
      // Leads and consent (FEAT-049, SCR-APP-043).
      { path: 'settings/leads', element: <LeadsSettingsPage /> },
      // Audit log (FEAT-060, SCR-APP-050).
      { path: 'settings/audit', element: <AuditPage /> },
      // Export all data (FEAT-062, SCR-APP-051).
      { path: 'settings/export', element: <ExportPage /> },
      // FEAT-010: SCR-APP-053 (Owner) and SCR-APP-060 (the receiving Admin).
      { path: 'settings/ownership', element: <OwnershipPage /> },
      { path: 'settings/plan', element: <PlanPage /> },
      { path: 'ownership/accept', element: <OwnershipAcceptPage /> },
      { path: 'settings/support-access', element: <SupportAccessPage /> },
      // Team (FEAT-006 two-step part, FEAT-007 members and invitations; SCR-APP-045).
      { path: 'settings/team', element: <TeamPage /> },
      // Channels (FEAT-034, SCR-APP-036).
      { path: 'settings/channels', element: <ChannelsPage /> },
      // Email channel (FEAT-036, SCR-APP-038).
      { path: 'settings/channels/email', element: <EmailChannelPage /> },
      { path: 'settings/channels/telegram', element: <TelegramChannelPage /> },
      // Website widget (FEAT-032, SCR-APP-037).
      { path: 'settings/widget', element: <WidgetSettingsPage /> },
      // My account (SCR-APP-055): name, email and devices (FEAT-008), two-step (FEAT-006).
      { path: 'account', element: <AccountPage /> },
      // My notifications (SCR-APP-056, FEAT-052): alerts by email and quiet hours, per business.
      { path: 'account/notifications', element: <NotificationsPage /> },
      { path: 'more', element: <MorePage /> },
      { path: 'no-permission', element: <NoPermission /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);
