/** Support access errors (FEAT-063 §3): the API maps `code` to a status. */
export type SupportErrorCode =
  'grant_exists' | 'not_active' | 'not_found' | 'no_grant' | 'grant_in_use' | 'tenant_suspended';

export class SupportError extends Error {
  override name = 'SupportError';
  constructor(readonly code: SupportErrorCode) {
    super(code);
  }
}
