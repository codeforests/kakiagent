/**
 * Central (role, capability) policy (ADR-020, SRS §2.1). The skeleton holds the
 * capabilities its two screens need; FEAT-005 and FEAT-007 complete the table and add
 * per-user grants (D3 approval rights).
 */
export type Role = 'owner' | 'admin' | 'agent';
export type Capability =
  | 'inbox.read'
  | 'inbox.reply'
  | 'settings.manage'
  | 'killswitch.toggle'
  /** Create and edit facts by hand (KB-07; FEAT-022). */
  | 'kb.manage'
  /** Chat with the assistant in the dashboard and teach it corrections (AGT-17; FEAT-027). */
  | 'coach.use'
  /** Require two-step verification of every member (AUTH-03; FEAT-006 D8). Owner only. */
  | 'security.manage'
  /** Invite, change roles of and deactivate members (DSH-03; FEAT-007 D3). */
  | 'team.manage'
  /** Grant or remove an Agent's approval rights (D3; FEAT-007). Owner only. */
  | 'team.grant_approval'
  /** Decide approvals by role (APR-02); Agents only through a grant, see `canApprove`. */
  | 'approvals.decide'
  /** Take a conversation from the teammate who owns it (INB-09; FEAT-043 D1). Owner and Admin. */
  | 'inbox.reassign'
  /** Move leads through the pipeline (LED-05; FEAT-050 D4). Owner and Admin. */
  | 'leads.manage'
  /** Export leads as CSV, after re-auth (LED-05, AUTH-03; FEAT-050 D1). Owner and Admin. */
  | 'leads.export'
  /** Merge contacts and undo merges (CHN-08; FEAT-039 §5.4). All staff. */
  | 'contacts.merge'
  /** Read, verify and export the audit log (GOV-01, GOV-02; FEAT-060 D2). Owner and Admin. */
  | 'audit.read'
  /** Log and work data-subject requests: find, export, correct, delete (GOV-05; FEAT-061). Owner and Admin. */
  | 'dsr.manage'
  /** Grant and revoke support access, and see its history (DSH-06; FEAT-063 D1, D11). Owner only. */
  | 'support.manage'
  /** Transfer ownership, schedule and restore the business's deletion (AUTH-06, AUTH-07; FEAT-010). Owner only. */
  | 'tenant.ownership'
  /** Choose what a downgrade keeps, apply it, resume paused items (DSH-07; FEAT-067 D7). Owner only. */
  | 'plan.choose'
  /** Accept new versions of the Terms, AUP and DPA (AUTH-08; FEAT-073 D4). Owner only. */
  | 'terms.accept';

const POLICY: Record<Role, ReadonlySet<Capability>> = {
  owner: new Set([
    'inbox.read',
    'inbox.reply',
    'settings.manage',
    'killswitch.toggle',
    'kb.manage',
    'coach.use',
    'security.manage',
    'team.manage',
    'team.grant_approval',
    'approvals.decide',
    'inbox.reassign',
    'leads.manage',
    'leads.export',
    'contacts.merge',
    'audit.read',
    'dsr.manage',
    'support.manage',
    'tenant.ownership',
    'plan.choose',
    'terms.accept',
  ]),
  admin: new Set([
    'inbox.read',
    'inbox.reply',
    'settings.manage',
    'killswitch.toggle',
    'kb.manage',
    'coach.use',
    'team.manage',
    'approvals.decide',
    'inbox.reassign',
    'leads.manage',
    'leads.export',
    'contacts.merge',
    'audit.read',
    'dsr.manage',
  ]),
  agent: new Set(['inbox.read', 'inbox.reply', 'contacts.merge']),
};

export function can(role: Role, capability: Capability): boolean {
  return POLICY[role].has(capability);
}

/** May this member decide approvals (D3, APR-02)? Owner and Admin by role, an Agent by grant. */
export function canApprove(m: { role: Role; approvalRights: boolean }): boolean {
  return can(m.role, 'approvals.decide') || (m.role === 'agent' && m.approvalRights);
}
