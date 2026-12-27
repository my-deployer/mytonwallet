import type {
  ApiPerpsBalanceWithdrawalPreview, ApiPerpsBalanceWithdrawalQuote, ApiPerpsOperation,
} from '../../api/types';
import type { GlobalState, PerpsTradeState } from '../types';

import { isPerpsMarginChange, isPerpsOrderFollowable, isPerpsWithdrawalInProgress } from '../../api/common/perps';
import { persistCache } from '../cache';
import { getActions, getGlobal, setGlobal } from '../index';
import { updatePerpsOperation, updatePerpsTrade } from '../reducers';
import { selectCurrentAccountId, selectPerpsBlockingOperation } from '../selectors';
import { getIsPerpsTradeSending } from './perps';

// Operations still awaiting the SDK response
export const executingOperationIds = new Set<string>();

const PRE_SUBMISSION_ERRORS = [
  'PerpsUnchanged', 'PerpsQuoteExpired', 'PerpsUnsupportedAccount', 'PerpsOperationPending', 'PerpsInvalidOperation',
];

export function persistPerpsSubmission(operation: ApiPerpsOperation) {
  const previous = getGlobal();
  const updated = updatePerpsOperation(previous, operation);
  if (updated === previous) throw new Error('Wallet is unavailable.');

  setGlobal(updated);
  try {
    if (!persistCache()) throw new Error('Could not save the operation. Please retry before submitting.');
  } catch (err) {
    setGlobal({ ...getGlobal(), byAccountId: previous.byAccountId });
    throw err;
  }
}

export function getPerpsOperationAfterSubmissionError(
  operation: ApiPerpsOperation, message: string, isWithdrawal: boolean,
): ApiPerpsOperation {
  if (isPerpsWithdrawalInProgress(operation)) {
    return { ...operation, state: 'unknown', error: 'PerpsExecutionUnknown' };
  }
  if (operation.state !== 'running') return operation;
  const rejected = PRE_SUBMISSION_ERRORS.find((code) => message.includes(code));
  if (!rejected && (isPerpsMarginChange(operation.kind) || isPerpsOrderFollowable(operation))) return operation;
  if (!rejected) {
    return {
      ...operation, state: 'unknown', stage: isWithdrawal ? 'withdrawal' : operation.stage,
      error: 'PerpsExecutionUnknown',
    };
  }
  return { ...operation, state: isWithdrawal ? 'partial' : 'failed', error: rejected };
}

/** Applies a late result only to the trade that requested it. The user may have closed it or started another. */
export function updateCurrentPerpsTrade(tradeId: string, update: Partial<PerpsTradeState>) {
  const global = getGlobal();
  if (global.perps.trade?.id !== tradeId) return false;

  setGlobal(updatePerpsTrade(global, update));
  return true;
}

/**
 * The account a Futures Balance withdrawal or deposit starts for. Nothing starts while a trade is being sent, and an
 * unresolved operation holds the balance, so the tap opens its status instead.
 */
export function getPerpsBalanceTradeAccountId(global: GlobalState) {
  const accountId = selectCurrentAccountId(global);
  if (!accountId || getIsPerpsTradeSending(global.perps.trade)) return undefined;

  const blockingOperation = selectPerpsBlockingOperation(global);
  if (blockingOperation) {
    getActions().openPerpsOperation({ operationId: blockingOperation.id });
    return undefined;
  }

  return accountId;
}

export function isSameWithdrawal(
  preview: ApiPerpsBalanceWithdrawalPreview | undefined,
  quote: ApiPerpsBalanceWithdrawalQuote,
) {
  return preview !== undefined && preview.balance === quote.balance && preview.amount === quote.amount
    && preview.receiveAmount === quote.receiveAmount && preview.firstTransferFee === quote.firstTransferFee;
}

export function isSameOperation(operation: ApiPerpsOperation, other: ApiPerpsOperation) {
  return operation.id === other.id
    && operation.accountId === other.accountId
    && operation.assetId === other.assetId
    && operation.kind === other.kind;
}
