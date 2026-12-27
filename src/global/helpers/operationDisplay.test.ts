import type { ApiOperation, ApiOperationState, ApiOperationStepState } from '../../api/types';
import type { OperationKindTexts, OperationStepState } from './operationDisplay';

import {
  buildOperationDisplayData, getOperationShownPhase, getOperationStatusTone, isBannerHeldByToast,
} from './operationDisplay';

// The worked examples of the plan's steps, the same on every platform: a deposit that pays for a buy, whose steps are
// the deposit, its arrival, the buy and its settlement

const STEP_IDS = ['deposit', 'arrival', 'buy', 'settlement'];

const TEXTS: OperationKindTexts = {
  titles: { inProgress: 'Buying Yes', completed: 'Bought Yes', failed: 'Couldn\'t Buy Yes' },
  subtitle: 'Fed Decision in December?',
  status: 'Status',
  actionTitles: { needsAction: 'Finish Buy', failed: 'Hide' },
  stepTitles: { deposit: 'Deposit', arrival: 'Arrival', buy: 'Buy', settlement: 'Fill' },
};

function operation(state: ApiOperationState, steps: ApiOperationStepState[], errorCode?: string) {
  return {
    id: 'operation',
    kind: 'depositAndBuy',
    accountId: 'account',
    state,
    steps: steps.map((stepState, index) => ({ id: STEP_IDS[index], state: stepState })),
    createdAt: 1,
    updatedAt: 1,
    error: errorCode ? { code: errorCode, message: errorCode } : undefined,
  } as unknown as ApiOperation;
}

describe('buildOperationDisplayData', () => {
  it.each<[string, ApiOperationState, string | undefined, ApiOperationStepState[], OperationStepState[]]>([
    ['E1', 'running', undefined, ['running', 'pending', 'pending', 'pending'],
      ['active', 'pending', 'pending', 'pending']],
    ['E2', 'waiting', undefined, ['done', 'running', 'pending', 'pending'], ['done', 'active', 'pending', 'pending']],
    ['E3', 'needsAuthorization', undefined, ['done', 'done', 'running', 'pending'],
      ['done', 'done', 'needsAction', 'pending']],
    ['E4', 'running', undefined, ['done', 'done', 'done', 'running'], ['done', 'done', 'done', 'active']],
    ['E5', 'needsAttention', 'buy_uncertain', ['done', 'done', 'done', 'failed'], ['done', 'done', 'done', 'unknown']],
    ['E6', 'needsAttention', 'price_moved', ['done', 'done', 'failed', 'pending'],
      ['done', 'done', 'failed', 'pending']],
    ['E7', 'failed', 'deposit_failed', ['failed', 'failed', 'pending', 'pending'],
      ['failed', 'pending', 'pending', 'pending']],
    ['E8', 'completed', undefined, ['done', 'done', 'done', 'done'], ['done', 'done', 'done', 'done']],
    ['E9', 'needsAttention', 'deposit_uncertain', ['failed', 'pending', 'pending', 'pending'],
      ['unknown', 'pending', 'pending', 'pending']],
  ])('%s: %s, %s', (_, state, errorCode, steps, expected) => {
    const { steps: shown } = buildOperationDisplayData(operation(state, steps, errorCode), TEXTS);

    expect(shown!.map(({ state: stepState }) => stepState)).toEqual(expected);
    expect(shown!.map(({ id, title }) => [id, title])).toEqual([
      ['deposit', 'Deposit'], ['arrival', 'Arrival'], ['buy', 'Buy'], ['settlement', 'Fill'],
    ]);
  });

  it('leaves the title of a step its kind doesn\'t name empty', () => {
    const { steps } = buildOperationDisplayData(
      operation('running', ['running', 'pending']), { ...TEXTS, stepTitles: undefined },
    );

    expect(steps).toEqual([
      { id: 'deposit', title: '', state: 'active' },
      { id: 'arrival', title: '', state: 'pending' },
    ]);
  });

  it('reads one waiting for the user, or whose outcome is unknown, as while it ran', () => {
    const waiting = buildOperationDisplayData(operation('needsAuthorization', ['done', 'done', 'pending']), TEXTS);
    expect(waiting).toMatchObject({ phase: 'needsAction', title: 'Buying Yes', actionTitle: 'Finish Buy' });
    expect(getOperationShownPhase(waiting)).toBe('needsAction');

    const uncertain = buildOperationDisplayData(
      operation('needsAttention', ['done', 'done', 'failed'], 'buy_uncertain'), TEXTS,
    );
    expect(uncertain).toMatchObject({ phase: 'failed', title: 'Buying Yes', isOutcomeUnknown: true });
    expect(getOperationShownPhase(uncertain)).toBe('needsAction');
    expect(getOperationStatusTone(getOperationShownPhase(uncertain))).toBe('accent');

    const stopped = buildOperationDisplayData(
      operation('needsAttention', ['done', 'done', 'failed'], 'price_moved'), TEXTS,
    );
    expect(stopped).toMatchObject({ phase: 'failed', title: 'Couldn\'t Buy Yes', actionTitle: 'Hide' });
    expect(stopped.isOutcomeUnknown).toBeUndefined();
    expect(getOperationStatusTone(getOperationShownPhase(stopped))).toBe('negative');

    const running = buildOperationDisplayData(operation('waiting', ['done', 'running', 'pending']), TEXTS);
    expect(running).toMatchObject({ phase: 'inProgress', title: 'Buying Yes' });
    expect(running.actionTitle).toBeUndefined();
    expect(getOperationStatusTone(getOperationShownPhase(running))).toBe('secondary');
  });

  it('offers no button on any surface for one whose outcome is unknown, ended or still followed', () => {
    const ended = buildOperationDisplayData(operation('failed', ['done', 'done', 'done', 'failed'], 'buy_uncertain'),
      TEXTS);
    const followed = buildOperationDisplayData({
      ...operation('needsAttention', ['done', 'done', 'running', 'running'], 'buy_uncertain'), isOutcomePending: true,
    } as ApiOperation, TEXTS);

    expect(ended).toMatchObject({ phase: 'failed', isOutcomeUnknown: true });
    expect(ended.actionTitle).toBeUndefined();
    expect(followed).toMatchObject({ phase: 'failed', isOutcomeUnknown: true });
    expect(followed.actionTitle).toBeUndefined();
  });
});

describe('isBannerHeldByToast', () => {
  it('holds the banner of a known end the toast tells, not one with an unknown outcome or waiting for the user', () => {
    expect(isBannerHeldByToast(operation('completed', ['done', 'done', 'done']))).toBe(true);
    expect(isBannerHeldByToast(operation('needsAttention', ['done', 'done', 'failed'], 'price_moved'))).toBe(true);
    expect(isBannerHeldByToast(operation('failed', ['failed', 'pending', 'pending'], 'deposit_not_sent'))).toBe(true);
    expect(isBannerHeldByToast(operation('needsAttention', ['done', 'done', 'failed'], 'buy_uncertain'))).toBe(false);
    expect(isBannerHeldByToast(operation('needsAuthorization', ['done', 'done', 'pending']))).toBe(false);
    expect(isBannerHeldByToast(operation('running', ['done', 'done', 'running']))).toBe(false);
  });
});
