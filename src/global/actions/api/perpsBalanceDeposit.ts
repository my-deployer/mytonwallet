import type { ApiPerpsBalanceDepositQuote, ApiPerpsDepositPaymentAsset } from '../../../api/types';
import type { PerpsTradeState } from '../../types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { Big } from '../../../lib/big.js';
import { getTranslation } from '../../../util/langProvider';
import { callApi, callApiWithThrow } from '../../../api';
import { toPerpsDepositPaymentAsset } from '../../../api/common/perps';
import { withEnclaveSessionRelease } from '../../helpers/enclave';
import {
  buildPerpsBalanceTrade, getPerpsErrorCode, getPerpsErrorDetails, hasPerpsAmount, isPerpsAmountEqual,
} from '../../helpers/perps';
import { getPerpsBalanceTradeAccountId, updateCurrentPerpsTrade } from '../../helpers/perpsSubmission';
import { addActionHandler, type getActions, getGlobal, setGlobal } from '../../index';
import { clearPerpsTrade, setPerpsTrade, updatePerpsTrade } from '../../reducers';
import { selectCurrentAccount, selectCurrentAccountId } from '../../selectors';

const ARBITRUM_USDC_ASSET = toPerpsDepositPaymentAsset(ARBITRUM_USDC_MAINNET);

addActionHandler('startPerpsBalanceDeposit', (global, actions) => {
  const accountId = getPerpsBalanceTradeAccountId(global);
  if (!accountId) return;

  setGlobal(setPerpsTrade(global, buildPerpsBalanceTrade(accountId, 'balanceDeposit', {
    balanceDeposit: { asset: ARBITRUM_USDC_ASSET },
  })));
  actions.loadPerpsDepositAssets();
});

addActionHandler('setPerpsBalanceDeposit', (global, _, payload) => {
  const { trade } = global.perps;
  const deposit = trade?.balanceDeposit;
  if (trade?.step !== 'balanceDeposit' || !deposit || trade.isPreparing) return undefined;

  const asset = 'asset' in payload ? payload.asset : deposit.asset;
  const amount = 'amount' in payload ? payload.amount : trade.amount;
  if (asset.tokenId === deposit.asset.tokenId && amount === trade.amount) return undefined;

  return updatePerpsTrade(global, { amount, balanceDeposit: { asset }, error: undefined, reviewNotice: undefined });
});

addActionHandler('loadPerpsBalanceDepositQuote', async (global) => {
  const { trade } = global.perps;
  const deposit = trade?.balanceDeposit;
  if (trade?.step !== 'balanceDeposit' || !deposit || trade.isPreparing || deposit.quote
    || !hasPerpsAmount(trade.amount)) return;

  const { id: tradeId, accountId, amount } = trade;
  const { asset } = deposit;
  if (asset.tokenId !== ARBITRUM_USDC_ASSET.tokenId) return;

  try {
    const quote = await callApiWithThrow('perpsPrepareBalanceDeposit', accountId, amount, asset, false);

    updateAwaitedDeposit(tradeId, amount, asset, { balanceDeposit: { asset, quote } });
  } catch (err) {
    updateAwaitedDeposit(tradeId, amount, asset, {
      error: getPerpsErrorCode(err), errorDetails: getPerpsErrorDetails(err),
    });
  }
});

// The first tap reviews a firm payment. Only a second tap on that review can ask for authorization.
addActionHandler('confirmPerpsBalanceDeposit', async (global) => {
  const { trade } = global.perps;
  const deposit = trade?.balanceDeposit;
  if (!trade || (trade.step !== 'balanceDeposit' && trade.step !== 'balanceDepositReview')
    || !deposit || trade.isPreparing || !hasPerpsAmount(trade.amount)
    || trade.accountId !== selectCurrentAccountId(global)) return;

  const { id: tradeId, accountId, amount, step } = trade;
  const { asset, quote } = deposit;
  const isConvertedForm = step === 'balanceDeposit' && asset.tokenId !== ARBITRUM_USDC_ASSET.tokenId;
  if (!isConvertedForm && (!quote || trade.error)) return;

  if (quote?.id && !getIsQuoteExpired(quote)) {
    if (!isDepositReviewValid(quote, asset, amount)) {
      setGlobal(updatePerpsTrade(global, {
        step: 'balanceDeposit', balanceDeposit: { asset }, error: 'PerpsReviewChanged',
      }));
      return;
    }
    setGlobal(updatePerpsTrade(global, {
      step: step === 'balanceDeposit' ? 'balanceDepositReview' : 'balanceDepositPassword',
      reviewNotice: undefined,
    }));
    return;
  }

  setGlobal(updatePerpsTrade(global, { isPreparing: true, error: undefined, errorDetails: undefined }));

  try {
    const firm = await callApiWithThrow('perpsPrepareBalanceDeposit', accountId, amount, asset, true);
    if (getGlobal().perps.trade?.balanceDeposit !== deposit) return;
    if (!firm.id || getIsQuoteExpired(firm) || !isDepositReviewValid(firm, asset, amount)) {
      throw new Error('PerpsReviewChanged');
    }
    let reviewNotice: string | undefined;
    if (quote && !isPerpsAmountEqual(firm.source.amount, quote.source.amount)) {
      reviewNotice = 'PerpsBalanceDepositUpdated';
    } else if (step === 'balanceDepositReview') {
      const previousFee = quote?.networkFee;
      const fee = firm.networkFee;
      reviewNotice = previousFee && fee && previousFee.symbol === fee.symbol && Big(fee.amount).gt(previousFee.amount)
        ? 'PerpsNetworkFeeChanged' : 'PerpsBalanceDepositRefreshed';
    }

    updateCurrentDeposit(tradeId, amount, asset, {
      step: 'balanceDepositReview',
      isPreparing: undefined,
      balanceDeposit: { asset, quote: firm },
      reviewNotice,
    });
  } catch (err) {
    if (getGlobal().perps.trade?.balanceDeposit !== deposit) return;
    updateCurrentDeposit(tradeId, amount, asset, {
      step: 'balanceDeposit', balanceDeposit: { asset }, isPreparing: undefined,
      error: getPerpsErrorCode(err), errorDetails: getPerpsErrorDetails(err),
    });
  }
});

addActionHandler('submitPerpsBalanceDeposit', withEnclaveSessionRelease(async (global, actions, payload) => {
  const { enclaveToken, quoteId } = payload;
  const { trade } = global.perps;
  const deposit = trade?.balanceDeposit;
  if (trade?.step !== 'balanceDepositPassword' || !deposit || trade.isPreparing
    || trade.accountId !== selectCurrentAccountId(global)) return;

  const { quote } = deposit;
  if (!quote?.id) {
    setGlobal(updatePerpsTrade(global, { step: 'balanceDeposit', balanceDeposit: { asset: deposit.asset } }));
    return;
  }

  if (quote.id !== quoteId) return;

  const { id: tradeId, accountId } = trade;
  setGlobal(updatePerpsTrade(global, { isPreparing: true }));

  try {
    if (getIsQuoteExpired(quote)) throw new Error('PerpsQuoteExpired');

    const result = await callApiWithThrow('perpsSubmitBalanceDeposit', accountId, enclaveToken, quote.id);
    if ('error' in result) throw new Error(result.error);

    if (result.mfaRequestHash) {
      const { mfaRequestHash } = result;
      updateCurrentPerpsTrade(tradeId, {
        step: 'balanceDepositMfa', isPreparing: undefined, balanceDeposit: { ...deposit, mfaRequestHash },
      });
      return;
    }

    finishDeposit(actions, trade, result.isPending ? 'EvmUserOperationPending' : 'PerpsAddingToBalance');
  } catch (err) {
    const error = getPerpsErrorCode(err);
    if (error === 'PerpsQuoteExpired') {
      // The SDK may reject a quote before its local deadline. Keep the terms visible but drop the submission ID.
      if (updateCurrentPerpsTrade(tradeId, {
        step: 'balanceDepositReview',
        isPreparing: undefined,
        balanceDeposit: { asset: deposit.asset, quote: { ...quote, id: undefined, expiresAt: undefined } },
      })) {
        actions.confirmPerpsBalanceDeposit();
      }
      return;
    }

    updateCurrentPerpsTrade(tradeId, {
      step: 'balanceDeposit',
      isPreparing: undefined,
      error,
      errorDetails: getPerpsErrorDetails(err),
      balanceDeposit: { asset: deposit.asset },
    });
  }
}));

// Polling the request also runs the SDK handler that adds the confirmed transfer to the history
addActionHandler('updatePerpsBalanceDepositMfaStatus', async (global, actions) => {
  const { trade } = global.perps;
  const mfaRequestHash = trade?.balanceDeposit?.mfaRequestHash;
  if (trade?.step !== 'balanceDepositMfa' || !mfaRequestHash) return;

  const result = await callApi('fetchMfaRequest', mfaRequestHash);
  if (!result?.isConfirmed || !result.txHash) return;

  if (getGlobal().perps.trade?.id === trade.id) finishDeposit(actions, trade, 'PerpsAddingToBalance');
});

function finishDeposit(actions: ReturnType<typeof getActions>, trade: PerpsTradeState, messageKey: string) {
  const global = getGlobal();
  if (global.perps.trade?.id === trade.id) setGlobal(clearPerpsTrade(global));
  if (selectCurrentAccountId(getGlobal()) !== trade.accountId) return;

  actions.showToast({ message: getTranslation(messageKey) });
  actions.loadPerpsSnapshot();
}

function isDepositReviewValid(
  quote: ApiPerpsBalanceDepositQuote, asset: ApiPerpsDepositPaymentAsset, amount: string,
) {
  const recipient = selectCurrentAccount(getGlobal())?.byChain.arbitrum?.address;
  return quote.networkFee && quote.address.toLowerCase() === recipient?.toLowerCase()
    && quote.source.tokenId === asset.tokenId && quote.source.chain === asset.chain
    && isPerpsAmountEqual(quote.receiveAmount, amount)
    && (asset.tokenId === ARBITRUM_USDC_ASSET.tokenId || Boolean(quote.depositAddress));
}

function getIsQuoteExpired(quote: ApiPerpsBalanceDepositQuote) {
  return !quote.expiresAt || quote.expiresAt <= Date.now();
}

/** A reply applies only while the deposit still shows the amount and the asset it was requested for */
function updateCurrentDeposit(
  tradeId: string,
  amount: string,
  asset: ApiPerpsDepositPaymentAsset,
  update: Partial<PerpsTradeState>,
) {
  const { trade } = getGlobal().perps;
  if (trade?.id !== tradeId || trade.amount !== amount || trade.balanceDeposit?.asset.tokenId !== asset.tokenId) {
    return;
  }

  updateCurrentPerpsTrade(tradeId, update);
}

/** An estimate applies only while the form still waits for one, never over a firm quote or the password screen */
function updateAwaitedDeposit(
  tradeId: string,
  amount: string,
  asset: ApiPerpsDepositPaymentAsset,
  update: Partial<PerpsTradeState>,
) {
  const { trade } = getGlobal().perps;
  if (trade?.step !== 'balanceDeposit' || trade.isPreparing || trade.balanceDeposit?.quote) return;

  updateCurrentDeposit(tradeId, amount, asset, update);
}
