/** Operator auth errors (FEAT-070 §3): the API maps `code` to a status. */
export type OperatorErrorCode =
  | 'link_invalid'
  | 'wrong_state'
  | 'code_invalid'
  | 'locked'
  | 'step_up_required'
  | 'not_found'
  | 'exists'
  | 'invalid';

export class OperatorError extends Error {
  override name = 'OperatorError';
  constructor(
    readonly code: OperatorErrorCode,
    readonly extra: { attemptsLeft?: number; until?: Date } = {},
  ) {
    super(code);
  }
}
