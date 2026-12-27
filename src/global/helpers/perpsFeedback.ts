import { addCallback } from '../../lib/teact/teactn';

import type { ApiOperation, ApiPerpsOperation } from '../../api/types';
import type { GlobalState, PerpsState } from '../types';

import { SECOND } from '../../util/dateFormat';
import { isPerpsMarginChange } from '../../api/common/perps';
import { getGlobal, setGlobal } from '../index';
import { selectAccountState, selectCurrentAccountId } from '../selectors/accounts';
import { getIsAppShown } from './misc';
import {
  isPerpsOperationStopped,
  isPerpsOperationUnderWay,
  isPerpsOperationUnsent,
  isPerpsPartialClose,
  isPerpsPayoutAwaitingAuthorization,
  isPerpsTradeFilled,
} from './perps';

type PerpsFeedback = NonNullable<PerpsState['feedback']>;

const DONE_FEEDBACK_DURATION = 3 * SECOND;
const WITHDRAWAL_STOP_CODES = new Set(['withdrawal_failed', 'withdrawal_uncertain']);
// Also how long a step waiting for the user stays
const FAILED_FEEDBACK_DURATION = 4 * SECOND;

let latestSubmissionId: string | undefined;
/** A result that the success toast hides, which gets its full time once that toast leaves */
let coveredFeedback: { feedback: PerpsFeedback; duration: number } | undefined;
/** Operations seen under way in this session, the only ones whose end gets a toast */
const underWayIds = new Set<string>();
/**
 * Operations seen under way in this session, also once they end, as the withdrawal of a close's proceeds can stop after
 * its trade ended the order
 */
const followedIds = new Set<string>();
/** Operations that already showed a done toast, such as a close once it fills and before its withdrawal ends */
const doneShownIds = new Set<string>();

addCallback((global: GlobalState) => {
  if (!coveredFeedback || global.successToast) return;

  const { feedback, duration } = coveredFeedback;
  coveredFeedback = undefined;
  endPerpsFeedbackLater(feedback, duration);
});

export function startPerpsFeedback(operation: ApiPerpsOperation) {
  latestSubmissionId = operation.id;
  const global = getGlobal();
  if (global.perps.feedback) setGlobal({ ...global, perps: { ...global.perps, feedback: undefined } });
}

export function finishPerpsFeedback(operation: ApiPerpsOperation, shouldSuppress = false) {
  const global = getGlobal();
  if (latestSubmissionId !== operation.id || selectCurrentAccountId(global) !== operation.accountId) return false;
  if (operation.kind === 'withdraw' || operation.kind === 'leverage' || isPerpsMarginChange(operation.kind)) {
    return true;
  }

  const feedback = global.perps.feedback;
  const isCurrent = feedback?.operationId === operation.id;
  // Keep the payout authorization or uncertainty notice in place of the trade result.
  if (isPerpsPayoutAwaitingAuthorization(operation) || operation.state === 'unknown') return true;
  // A close filled in part did trade, so it tells its result as a reduce
  const isFilled = isPerpsTradeFilled(operation) || isPerpsPartialClose(operation);
  if (!shouldSuppress && isFilled) {
    if (!doneShownIds.has(operation.id)) {
      setPerpsFeedback(operation, 'done');
    }
    return true;
  }
  // A failure toasts on the Futures screen too, beside its banner, as on iOS and Android
  if (!shouldSuppress && operation.state === 'failed') {
    if (!isCurrent || feedback.phase !== 'failed') setPerpsFeedback(operation, 'failed');
    return true;
  }
  if (isCurrent) setGlobal({ ...global, perps: { ...global.perps, feedback: undefined } });
  return true;
}

export function followPerpsOperationEnd(operation: ApiPerpsOperation) {
  const { id, kind, state } = operation;
  // The order of a Futures route order is told by that operation's banner, from its swap to its position
  if (operation.routeOperationId) return;
  if (isPerpsOperationUnderWay(operation)) {
    underWayIds.add(id);
    followedIds.add(id);
    return;
  }
  if (!underWayIds.delete(id)) return;

  const { feedback, trade, hiddenOperationStates } = getGlobal().perps;
  // A refusal that opened the review again has its banner hidden before it gets here
  const isFollowed = feedback?.operationId === id || trade?.operationId === id || hiddenOperationStates?.[id] === state;
  if (isFollowed || kind === 'leverage' || isPerpsMarginChange(kind) || isPerpsOperationUnsent(operation)) return;

  if (state === 'failed' || state === 'unknown') {
    setPerpsFeedback(operation, 'failed');
  } else if ((isPerpsPartialClose(operation) || !isPerpsOperationStopped(operation)) && !doneShownIds.has(id)) {
    setPerpsFeedback(operation, 'done');
  }
}

/**
 * An order whose withdrawal failed, or that the app could not confirm, tells so in the toast, even after the toast of
 * its trade, and its banner stays, as on Android
 */
export function followPerpsWithdrawalStop(accountId: string, previous: ApiOperation[], next: ApiOperation[]) {
  const perpsOperations = selectAccountState(getGlobal(), accountId)?.perpsOperations;

  next.forEach((operation) => {
    const code = operation.kind === 'perpsOrder' ? operation.error?.code : undefined;
    if (!code || !WITHDRAWAL_STOP_CODES.has(code)) return;

    // A record that comes already stopped is told only for an order followed under way in this session, as an end
    const before = previous.find(({ id }) => id === operation.id);
    const isNew = before ? before.kind === 'perpsOrder' && before.error?.code !== code : followedIds.has(operation.id);
    if (!isNew) return;

    const perpsOperation = perpsOperations?.[operation.id];
    if (perpsOperation) setPerpsFeedback(perpsOperation, 'failed');
  });
}

/**
 * A step that came to wait for the user to confirm it, as the withdrawal of a filled close or reduce, tells so in the
 * toast once, and its banner keeps the action
 */
export function followPerpsAuthorization(previous: ApiPerpsOperation | undefined, operation: ApiPerpsOperation) {
  if (!previous || isPerpsPayoutAwaitingAuthorization(previous) || !isPerpsPayoutAwaitingAuthorization(operation)) {
    return;
  }

  setPerpsFeedback(operation, 'authorize');
}

function setPerpsFeedback(operation: ApiPerpsOperation, phase: PerpsFeedback['phase']) {
  const { id: operationId, accountId } = operation;
  const global = getGlobal();
  if (selectCurrentAccountId(global) !== accountId || !getIsAppShown(global)) return;

  const feedback = { accountId, operationId, phase };
  setGlobal({ ...global, perps: { ...global.perps, feedback } });
  if (phase === 'done') doneShownIds.add(operationId);

  const duration = phase === 'done' ? DONE_FEEDBACK_DURATION : FAILED_FEEDBACK_DURATION;
  if (global.successToast) {
    coveredFeedback = { feedback, duration };
  } else {
    endPerpsFeedbackLater(feedback, duration);
  }
}

/** The toast of an operation goes once the user acts on its banner, which tells the same */
export function endPerpsFeedbackOf(global: GlobalState, operationId: string): GlobalState {
  if (coveredFeedback?.feedback.operationId === operationId) coveredFeedback = undefined;

  return global.perps.feedback?.operationId === operationId
    ? { ...global, perps: { ...global.perps, feedback: undefined } }
    : global;
}

function endPerpsFeedbackLater(feedback: PerpsFeedback, duration: number) {
  window.setTimeout(() => {
    const current = getGlobal();
    if (current.perps.feedback !== feedback) return;
    setGlobal({ ...current, perps: { ...current.perps, feedback: undefined } });
  }, duration);
}
