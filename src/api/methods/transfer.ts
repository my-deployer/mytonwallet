import type {
  ApiAccountAny,
  ApiChain,
  ApiCheckTransactionDraftOptions,
  ApiCheckTransactionDraftResult,
  ApiLocalTransactionParams,
  ApiSentTransferOutcome,
  ApiSubmitGasfullTransferResult,
  ApiSubmitGaslessTransferResult,
  ApiSubmitTransferOptions,
  ApiTransactionActivity,
  ApiTransferPayload,
  OnApiUpdate,
} from '../types';
import { ApiCommonError, ApiTransactionError } from '../types';

import { MINT_CARD_ADDRESS, MINT_CARD_COMMENT } from '../../config';
import { parseAccountId } from '../../util/account';
import { getTokenInfo } from '../../util/chain';
import { CircuitOpenError } from '../../util/circuitBreaker';
import { SECOND } from '../../util/dateFormat';
import { logDebugError } from '../../util/logs';
import { buildMintCardPayment } from '../../util/mintCardPayment';
import { pause } from '../../util/schedulers';
import { buildTokenId } from '../../util/tokenId';
import { getChainByTokenId, getNativeToken } from '../../util/tokens';
import chains from '../chains';
import { fetchStoredAccount, fetchStoredAddress } from '../common/accounts';
import { sentActivities } from '../common/activities/activityEvents';
import { writePerpsDeposit } from '../common/activities/swapReconciler';
import { buildLocalTransaction } from '../common/helpers';
import { getMfaRequest } from '../common/mfa';
import { capturePendingTransferBalances, registerPendingTransfer } from '../common/pendingBalances';
import { listDepositReceipts } from '../common/providerPayment';
import { bytesToBase64 } from '../common/utils';
import { reportSent } from '../common/walletEvents';
import { isFetchNetworkError } from '../errors';
import { requireMfaMethods } from './optional';
import { refreshMintCards } from './polling';

let onUpdate: OnApiUpdate;

const DRAFT_CACHE_TTL = 5 * SECOND;
const DEPOSIT_APPROVAL_POLL_INTERVAL = 5 * SECOND;
const DRAFT_CACHE_MAX_ENTRIES = 64;
const TELEGRAM_WALLET_PUBLIC_KEY_MISMATCH_ERROR: string = ApiTransactionError.TelegramWalletPublicKeyMismatch;

type DraftCacheEntry = {
  value?: ApiCheckTransactionDraftResult;
  expiresAt: number;
  inFlight?: Promise<ApiCheckTransactionDraftResult>;
};

const draftCache = new Map<string, DraftCacheEntry>();
const followedDepositAccountIds = new Set<string>();

function buildDraftCacheKey(chain: ApiChain, options: ApiCheckTransactionDraftOptions) {
  const {
    accountId,
    toAddress,
    tokenAddress,
    amount,
    payload,
    stateInit,
    allowGasless,
  } = options;

  return JSON.stringify({
    chain,
    accountId,
    toAddress,
    tokenAddress,
    amount: amount?.toString(),
    isAmountExact: options.isAmountExact,
    payload: normalizePayloadForKey(payload),
    stateInit,
    allowGasless,
  });
}

function pruneDraftCache(now: number) {
  for (const [key, entry] of draftCache) {
    if (entry.expiresAt <= now) {
      draftCache.delete(key);
    }
  }

  while (draftCache.size > DRAFT_CACHE_MAX_ENTRIES) {
    const oldestKey = draftCache.keys().next().value;
    if (oldestKey === undefined) break;
    draftCache.delete(oldestKey);
  }
}

function normalizePayloadForKey(payload?: ApiTransferPayload) {
  if (!payload) return undefined;

  if (payload.type === 'comment') {
    return {
      type: payload.type,
      text: payload.text,
      shouldEncrypt: payload.shouldEncrypt ?? false,
    };
  }

  if (payload.type === 'base64') {
    return {
      type: payload.type,
      data: payload.data,
    };
  }

  return {
    type: payload.type,
    data: bytesToBase64(payload.data),
  };
}

export function initTransfer(_onUpdate: OnApiUpdate) {
  onUpdate = _onUpdate;
}

export async function checkTransactionDraft(
  chain: ApiChain,
  options: ApiCheckTransactionDraftOptions,
  signal?: AbortSignal,
) {
  if (signal) return chains[chain].checkTransactionDraft(options, signal);

  const cacheKey = buildDraftCacheKey(chain, options);
  const now = Date.now();
  pruneDraftCache(now);
  const cached = draftCache.get(cacheKey);

  if (cached) {
    if (cached.value && cached.expiresAt > now) {
      draftCache.delete(cacheKey);
      draftCache.set(cacheKey, cached);
      return cached.value;
    }
    if (cached.inFlight) {
      draftCache.delete(cacheKey);
      draftCache.set(cacheKey, cached);
      return cached.inFlight;
    }
    draftCache.delete(cacheKey);
  }

  const entry: DraftCacheEntry = { expiresAt: now + DRAFT_CACHE_TTL };
  const inFlight = chains[chain].checkTransactionDraft(options)
    .then((result) => {
      if (draftCache.get(cacheKey) === entry) {
        entry.inFlight = undefined;
        // Flags unknown for want of the known-address list may be known by the next check
        if (!('error' in result) && !result.isKnownAddressListMissing) {
          entry.value = result;
          entry.expiresAt = Date.now() + DRAFT_CACHE_TTL;
        } else {
          draftCache.delete(cacheKey);
        }
      }
      return result;
    })
    .catch((err): ApiCheckTransactionDraftResult => {
      if (draftCache.get(cacheKey) === entry) draftCache.delete(cacheKey);
      if (err instanceof CircuitOpenError || isFetchNetworkError(err)) {
        return { error: ApiCommonError.ServerError };
      }
      throw err;
    });

  entry.inFlight = inFlight;
  draftCache.set(cacheKey, entry);
  pruneDraftCache(now);

  return inFlight;
}

export async function submitTransfer(
  chain: ApiChain,
  options: ApiSubmitTransferOptions,
): Promise<{
  activityId?: string;
  mfaRequestHash?: string;
  isPending?: true;
  nearIntentsTxHash?: string;
} | { error: string }> {
  const {
    realFee,
    isGasless,
    dieselAmount = 0n,
    isGaslessWithStars,
    gaslessTransaction,
    mintCardType,
    ...commonOptions
  } = options;
  const {
    accountId,
    toAddress,
    amount,
    tokenAddress,
    payload,
    activityType,
    activityExtra,
  } = options;

  const fromAddress = await fetchStoredAddress(accountId, chain);
  if (mintCardType) {
    const cards = await refreshMintCards(accountId, isGasless);
    const card = cards?.[mintCardType];
    const payment = card && buildMintCardPayment(card, parseAccountId(accountId).network, getTokenInfo());
    if (!card || !Number.isInteger(card.notMinted) || card.notMinted <= 0
      || !Number.isInteger(card.all) || card.all < card.notMinted
      || !payment || payment.amount !== amount || payment.tokenAddress !== tokenAddress
      || chain !== getChainByTokenId(payment.tokenId) || payment.tokenId !== buildTokenId(chain, tokenAddress)
      || toAddress !== MINT_CARD_ADDRESS || options.stateInit !== undefined
      || payload?.type !== 'comment' || payload.text !== MINT_CARD_COMMENT || payload.shouldEncrypt
      || gaslessTransaction
      || (isGasless
        ? !tokenAddress || dieselAmount < 0n
        : isGaslessWithStars || dieselAmount || options.noFeeCheck || options.fee !== undefined)) {
      return { error: ApiTransactionError.MintCardQuoteExpired };
    }

    // A balance drop to exactly the price must never turn a card payment into a Max transfer.
    if (!tokenAddress) commonOptions.isAmountExact = true;
  }

  const tokenId = tokenAddress
    ? buildTokenId(chain, tokenAddress)
    : getNativeToken(chain).tokenId;
  const balancesBeforeTransfer = capturePendingTransferBalances(accountId, chain, tokenId);

  const deposit = activityExtra?.perpsDeposit;
  let result: ApiSubmitGasfullTransferResult | ApiSubmitGaslessTransferResult | { error: string };

  if (isGasless) {
    if (commonOptions.providerPayment) throw new Error('A provider payment cannot be gasless');
    if (tokenAddress === undefined) {
      throw new Error('tokenAddress is required for gasless transfer');
    }

    result = await chains[chain].submitGaslessTransfer({
      ...commonOptions,
      tokenAddress,
      dieselAmount,
      isGaslessWithStars,
      gaslessTransaction,
    });
  } else {
    // A standalone balance deposit has no backend swap to follow, so its receipt restores the history entry
    if (commonOptions.providerPayment && deposit?.status === 'pending' && !deposit.backendSwapId) {
      commonOptions.providerPayment = {
        ...commonOptions.providerPayment,
        receipt: { deposit, tokenId, fromAddress, amount: amount.toString(), fee: (realFee ?? 0n).toString() },
      };
    }
    result = await chains[chain].submitGasfullTransfer(commonOptions);
  }

  if ('error' in result) {
    if (result.error === TELEGRAM_WALLET_PUBLIC_KEY_MISMATCH_ERROR) {
      onUpdate({
        type: 'updateAccount',
        accountId,
        accountType: 'view',
      });
    }

    return result;
  }

  const comment = payload?.type === 'comment' && !payload.shouldEncrypt ? payload.text : undefined;
  const { network } = parseAccountId(accountId);
  const isSelfTransfer = chains[chain].normalizeAddress(toAddress, network)
    === chains[chain].normalizeAddress(fromAddress, network);
  const pendingAmount = isSelfTransfer ? 0n : amount;

  if (result.mfaRequest || result.mfaRequestHash) {
    const { publishSignedMfaRequest, registerMfaConfirmationHandler } = requireMfaMethods();
    const mfaResult = result.mfaRequestHash ? { mfaRequestHash: result.mfaRequestHash }
      : await publishSignedMfaRequest(accountId, chain, result.mfaRequest!);
    // The confirmation handler runs only while a screen polls the request, so the receipt lists the deposit otherwise
    if (commonOptions.providerPayment?.receipt) followDepositReceipts(accountId);
    registerMfaConfirmationHandler(mfaResult.mfaRequestHash, (txHash) => {
      reportSent('transfer_sent', accountId, chain, fromAddress, tokenId, txHash);
      registerPendingTransfer(
        accountId, chain, { tokenId, amount: pendingAmount, fee: realFee ?? 0n }, balancesBeforeTransfer,
        (update) => onUpdate(update),
      );
      createLocalTransactions(accountId, chain, [{
        ...result.localActivityParams,
        id: txHash,
        amount,
        fromAddress,
        toAddress,
        comment,
        fee: realFee ?? 0n,
        tokenId,
        externalMsgHashNorm: txHash,
        ...(activityType && { type: activityType }),
        ...(activityExtra && { extra: activityExtra }),
      }]);
    });
    return mfaResult;
  }

  const releasePendingTransfer = result.txId
    ? registerPendingTransfer(
      accountId, chain, { tokenId, amount: pendingAmount, fee: realFee ?? 0n }, balancesBeforeTransfer,
      (update) => onUpdate(update),
    )
    : undefined;

  const [localActivity] = createLocalTransactions(accountId, chain, [{
    ...result.localActivityParams,
    id: result.txId!,
    amount,
    fromAddress,
    toAddress,
    comment,
    fee: realFee ?? 0n,
    tokenId,
    ...(activityType && { type: activityType }),
    ...(activityExtra && { extra: { ...result.localActivityParams?.extra, ...activityExtra } }),
  }]);

  if ('paymentLink' in result && result.paymentLink) {
    onUpdate({ type: 'openUrl', url: result.paymentLink, isExternal: true });
  }

  if ('outcome' in result && result.outcome) {
    // Such a transfer learns its transaction hash only with its outcome
    void applySentTransferOutcome(accountId, localActivity, result.outcome, releasePendingTransfer)
      .then((txHash) => reportSent('transfer_sent', accountId, chain, fromAddress, tokenId, txHash));
  } else if (!isGaslessWithStars && !('paymentLink' in result && result.paymentLink)) {
    // A transfer that still waits for the user to pay its fee may never be sent
    reportSent('transfer_sent', accountId, chain, fromAddress, tokenId, result.txId);
  }

  // A pending broadcast can carry the normalized history hash in place of the original message hash.
  const nearIntentsTxHash = !result.isPending && commonOptions.providerPayment && deposit?.source === 'nearIntents'
    ? result.msgHashForCexSwap
    : undefined;

  return {
    activityId: localActivity.id,
    ...(nearIntentsTxHash && { nearIntentsTxHash }),
    ...(result.isPending && { isPending: true }),
  };
}

/**
 * Gives the history row of each standalone Futures deposit the account signed but never listed, and keeps polling
 * only while one waits for two-factor approval. A row the history already has merges into it.
 */
export function followDepositReceipts(accountId: string, account?: ApiAccountAny) {
  if (followedDepositAccountIds.has(accountId)) return;
  followedDepositAccountIds.add(accountId);

  void (async () => {
    try {
      const { byChain } = account ?? await fetchStoredAccount(accountId);
      while (await listDepositRows(accountId, byChain)) await pause(DEPOSIT_APPROVAL_POLL_INTERVAL);
    } catch (err) {
      logDebugError('followDepositReceipts', err);
    } finally {
      followedDepositAccountIds.delete(accountId);
    }
  })();
}

async function listDepositRows(accountId: string, byChain: ApiAccountAny['byChain']) {
  const address = byChain.arbitrum?.address;
  if (!address) return 0;

  const { network } = parseAccountId(accountId);
  return listDepositReceipts(network, address, async (receipt) => {
    const chain = getChainByTokenId(receipt.tokenId);
    if (byChain[chain]?.address !== receipt.fromAddress) return undefined;

    let txId = receipt.txId;
    if (receipt.mfaRequestHash) {
      const request = await getMfaRequest({ hash: receipt.mfaRequestHash });
      if (!request.isConfirmed || !request.txHash) return false;
      txId = request.txHash;
    }

    const { deposit } = receipt;
    const local = buildLocalTransaction({
      id: txId, tokenId: receipt.tokenId, amount: BigInt(receipt.amount), fee: BigInt(receipt.fee),
      fromAddress: receipt.fromAddress, toAddress: deposit.depositAddress, comment: deposit.depositMemo,
      type: 'perps_deposit', extra: { perpsDeposit: deposit },
      ...(chain === 'ton' && { externalMsgHashNorm: txId }),
    }, chains[chain].normalizeAddress(deposit.depositAddress, network), 0);
    onUpdate({
      type: 'newLocalActivities',
      accountId,
      activities: [writePerpsDeposit({ ...local, timestamp: receipt.timestamp }, deposit)],
    });
    return true;
  });
}

/** Such a local activity has no transaction hash to pair it with the activity the chain reports, so the hash is
 * written into it once known. A transfer that did not happen is marked failed */
async function applySentTransferOutcome(
  accountId: string,
  localActivity: ApiTransactionActivity,
  pendingOutcome: Promise<ApiSentTransferOutcome | undefined>,
  releasePendingTransfer?: NoneToVoidFunction,
) {
  const outcome = await pendingOutcome.catch((err: unknown) => {
    logDebugError('applySentTransferOutcome', err);
    return undefined;
  });

  if (!outcome) return undefined;

  // An operation that never ran moved no balance, and one that reverted paid only the gas token fee
  if (outcome.isFailed) releasePendingTransfer?.();

  onUpdate({
    type: 'newLocalActivities',
    accountId,
    activities: [{
      ...localActivity,
      ...(outcome.txHash && { externalMsgHashNorm: outcome.txHash }),
      ...(outcome.isFailed && { status: 'failed' }),
    }],
  });

  return outcome.isFailed ? undefined : outcome.txHash;
}

export function createLocalTransactions(
  accountId: string,
  chain: ApiChain,
  transactions: ApiLocalTransactionParams[],
) {
  const { network } = parseAccountId(accountId);

  const localTransactions = transactions.map((transaction, index) => {
    const { toAddress, normalizedAddress } = transaction;

    return buildLocalTransaction(
      transaction,
      normalizedAddress ?? chains[chain].normalizeAddress(toAddress, network),
      index,
    );
  });

  if (localTransactions.length) {
    onUpdate({
      type: 'newLocalActivities',
      activities: localTransactions,
      accountId,
    });
    sentActivities.runCallbacks(accountId, localTransactions);
  }

  return localTransactions;
}

export function fetchEstimateDiesel(accountId: string, chain: ApiChain, tokenAddress: string) {
  return chains[chain].fetchEstimateDiesel(accountId, tokenAddress);
}
