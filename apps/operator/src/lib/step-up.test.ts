import { describe, expect, it, vi } from 'vitest';
import { OpsApiError } from './api.ts';
import { runWithStepUp } from './step-up.ts';

const required = () => new OpsApiError(403, 'step_up_required', '');

describe('runWithStepUp', () => {
  it('runs the action alone when no code is given', async () => {
    const stepUp = vi.fn();
    const action = vi.fn().mockResolvedValue('done');
    expect(await runWithStepUp({ code: null, stepUp, action })).toEqual({
      ok: true,
      value: 'done',
    });
    expect(stepUp).not.toHaveBeenCalled();
  });
  it('asks for a code when the action needs a step-up and none was given', async () => {
    const action = vi.fn().mockRejectedValue(required());
    expect(await runWithStepUp({ code: null, stepUp: vi.fn(), action })).toEqual({
      ok: false,
      needsCode: true,
    });
    expect(action).toHaveBeenCalledTimes(1);
  });
  it('steps up first, then retries the action once on step_up_required', async () => {
    const stepUp = vi.fn().mockResolvedValue({});
    const action = vi.fn().mockRejectedValueOnce(required()).mockResolvedValueOnce('ok');
    expect(await runWithStepUp({ code: { code: '123456' }, stepUp, action })).toEqual({
      ok: true,
      value: 'ok',
    });
    expect(stepUp).toHaveBeenCalledWith({ code: '123456' });
    expect(action).toHaveBeenCalledTimes(2);
  });
  it('gives up after one retry', async () => {
    const action = vi.fn().mockRejectedValue(required());
    const r = await runWithStepUp({ code: { code: '123456' }, stepUp: vi.fn(), action });
    expect(r).toEqual({ ok: false, needsCode: true });
    expect(action).toHaveBeenCalledTimes(2);
  });
  it('passes on a refused code and other errors', async () => {
    const wrong = new OpsApiError(400, 'code_invalid', '', { attemptsLeft: 4 });
    const action = vi.fn();
    await expect(
      runWithStepUp({ code: { code: '000000' }, stepUp: vi.fn().mockRejectedValue(wrong), action }),
    ).rejects.toBe(wrong);
    expect(action).not.toHaveBeenCalled();
    const conflict = new OpsApiError(409, 'already_suspended', '');
    await expect(
      runWithStepUp({ code: null, stepUp: vi.fn(), action: vi.fn().mockRejectedValue(conflict) }),
    ).rejects.toBe(conflict);
  });
});
