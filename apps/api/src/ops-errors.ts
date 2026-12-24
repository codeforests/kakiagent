import type { OpsErrorCode } from '@kaki/contracts';

/** An operator API error (§3): `{ error, message }` plus the extras the code carries. */
export class OpsHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: OpsErrorCode,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/** Status and message per code (§3). */
export const OPS_ERRORS: Record<OpsErrorCode, { status: number; message: string }> = {
  bad_request: { status: 400, message: 'Invalid request' },
  rate_limited: { status: 429, message: 'Too many sign-in links. Try again in a few minutes.' },
  link_invalid: {
    status: 400,
    message: 'This sign-in link has expired or was already used. Ask for a new one.',
  },
  unauthenticated: { status: 401, message: 'Sign in to continue' },
  expired: { status: 401, message: 'Your session has ended. Sign in again.' },
  two_step_required: { status: 403, message: 'Enter your authenticator code first.' },
  step_up_required: { status: 403, message: 'Confirm with a fresh authenticator code.' },
  wrong_state: { status: 409, message: 'This step does not apply to your session.' },
  code_invalid: { status: 400, message: "That code didn't work. Check it and try again." },
  locked: { status: 423, message: 'Too many wrong codes. Try again later.' },
  not_found: { status: 404, message: 'Not found' },
  same_plan: { status: 409, message: 'The tenant is already on this plan.' },
  already_suspended: { status: 409, message: 'The tenant is already suspended.' },
  not_suspended: { status: 409, message: 'The tenant is not suspended.' },
  // FEAT-063 §3: support sessions.
  no_grant: { status: 409, message: 'The tenant has not granted support access.' },
  grant_in_use: { status: 409, message: 'Another support person is using this grant.' },
  tenant_suspended: { status: 409, message: 'The tenant is suspended.' },
  support_ended: { status: 403, message: 'Support access has ended.' },
  area_not_granted: { status: 403, message: 'This area was not included in the grant.' },
  // FEAT-010 §3, D12.
  tenant_deleting: { status: 409, message: 'The tenant is scheduled for deletion.' },
  // FEAT-072 §3: the security incident register.
  stale: {
    status: 409,
    message: 'Someone else changed this incident. Reload to see their changes.',
  },
  incident_closed: { status: 409, message: 'This incident is closed.' },
  tenants_pending: {
    status: 409,
    message: 'Every affected tenant needs a sent notice, and no tenant can still be possible.',
  },
  tenants_affected: { status: 409, message: 'An affected tenant means this was a breach.' },
  notice_sent: { status: 409, message: 'This tenant already has a notice.' },
  notice_pending: { status: 409, message: 'A notice to this tenant is still being sent.' },
  no_initial: { status: 409, message: 'Send the initial notice first.' },
  not_affected: { status: 409, message: 'Mark the tenant as affected first.' },
  tenant_not_found: { status: 404, message: 'One of these tenants does not exist.' },
  no_support_email: {
    status: 409,
    message: 'Set SUPPORT_EMAIL first: every notice names a contact.',
  },
  // FEAT-073 §3: legal document versions.
  version_exists: { status: 409, message: 'This version label is already used.' },
  version_scheduled: {
    status: 409,
    message: 'A version of this document is already scheduled. Withdraw it first.',
  },
  no_changes: { status: 409, message: 'The sub-processor list has not changed.' },
  effective_too_soon: {
    status: 400,
    message: 'This change needs 30 days of notice. Choose a later date.',
  },
  effective_in_past: { status: 400, message: 'Choose today or a later date.' },
  unsupported_characters: {
    status: 400,
    message: 'The DPA text has a character the PDF cannot show.',
  },
  not_scheduled: { status: 409, message: 'Only a scheduled version can be withdrawn.' },
};
