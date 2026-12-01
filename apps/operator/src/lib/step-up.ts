import type { OpsSecondFactorBody } from '@kaki/contracts';
import { errorCode } from './api.ts';

/**
 * Step-up inside dialogs (ui-design SCR-OPS-003, FEAT-070 D4): with a code, confirm it
 * first, then run the action; an action refused with `step_up_required` is retried once
 * after a fresh step-up, and otherwise asks the dialog to show the code field.
 */
export type StepUpOutcome<T> = { ok: true; value: T } | { ok: false; needsCode: true };

export async function runWithStepUp<T>({
  code,
  stepUp,
  action,
}: {
  code: OpsSecondFactorBody | null;
  stepUp: (body: OpsSecondFactorBody) => Promise<unknown>;
  action: () => Promise<T>;
}): Promise<StepUpOutcome<T>> {
  if (code) await stepUp(code);
  try {
    return { ok: true, value: await action() };
  } catch (err) {
    if (errorCode(err) !== 'step_up_required') throw err;
    // Without a code the dialog asks for one; with a fresh step-up, try once more.
    if (!code) return { ok: false, needsCode: true };
    try {
      return { ok: true, value: await action() };
    } catch (again) {
      if (errorCode(again) === 'step_up_required') return { ok: false, needsCode: true };
      throw again;
    }
  }
}
