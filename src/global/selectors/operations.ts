import type { UiAddonOperationKind } from '../../addons';
import type {
  ApiActivity, ApiOperation, ApiPerpsAccountPosition, ApiPerpsOperation, ApiPerpsQuote,
} from '../../api/types';
import type { GlobalState, PerpsOperationReceipt } from '../types';

import { ARBITRUM_USDC_MAINNET } from '../../config';
import { parseTxId } from '../../util/activities';
import { MEMO_EMPTY_ARRAY } from '../../util/memo';
import memoize from '../../util/memoize';
import { getUiAddon, selectIsAddonEnabled } from '../../addons';
import { isPerpsMarginChange, PERPS_BALANCE_ASSET_ID } from '../../api/common/perps';
import { CORE_OPERATION_KINDS } from '../helpers/coreOperationKinds';
import {
  isOperationDepositDone, isOperationGoingOn, isOperationStopped, isOperationUnderWay,
} from '../helpers/operationState';
import {
  findPerpsOrderOperation,
  getPerpsStoppedProceedsWithdrawal,
  getPerpsUncertainStep,
  isPerpsOperationStopped,
  isPerpsOperationUnderWay,
  isPerpsOperationUnsent,
  isPerpsPartialClose,
} from '../helpers/perps';
import { selectCurrentAccountState } from './accounts';
import { selectCurrentAccountPerps, selectPerpsToastFeedback } from './perps';

export type ActivityOperationStatus = 'pending' | 'failed';

export type ActivityOperationStatuses = Record<string, ActivityOperationStatus>;

export interface OperationBannerScope {
  isFutures?: boolean;
  /** Only the addon's operations, as the addon's own screen shows them */
  isAddon?: boolean;
  assetId?: string;
  tokenId?: string;
}

/** Keys are `perps:<id>`, `addon:<id>` for an operation of the addon, or `operation:<id>` for one of the app's own */
export interface OperationBannerKeys {
  inProgress?: string;
  /** The newest operation that stopped or waits for the user */
  stopped?: string;
}

interface OperationBanners {
  wallet: OperationBannerKeys;
  futures: OperationBannerKeys;
  addon: OperationBannerKeys;
  byAssetId: Record<string, OperationBannerKeys>;
  byTokenId: Record<string, OperationBannerKeys>;
}

interface BannerCandidate {
  key: string;
  createdAt: number;
  slot: keyof OperationBannerKeys;
  isFutures: boolean;
  isAddon?: boolean;
  assetId?: string;
  tokenIds: string[];
  /** A toast tells of the operation now, or its confirmation sends it, so it holds its slot without a banner */
  isHidden?: boolean;
}

export const PERPS_BANNER_KEY_PREFIX = 'perps:';
export const ADDON_BANNER_KEY_PREFIX = 'addon:';
/** The key prefix of an operation of a kind the app itself has, such as a swap route */
export const OPERATION_BANNER_KEY_PREFIX = 'operation:';

const EVM_HASH_PREFIX = '0x';

export function selectActivityOperationStatuses(global: GlobalState) {
  const accountState = selectCurrentAccountState(global);
  const addonOperations = selectIsAddonEnabled(global) ? getUiAddon()?.operations : undefined;

  return buildActivityOperationStatuses(
    accountState?.perpsOperations,
    global.perps.hiddenOperationStates,
    accountState?.operations,
    addonOperations?.getActivityId,
  );
}

/**
 * An operation may store the hash of a transfer that the app sent while the transfer was still local. The activity
 * keeps that hash in `externalMsgHashNorm`.
 */
export function getActivityOperationStatus(activity: ApiActivity, statuses: ActivityOperationStatuses) {
  if (activity.kind !== 'transaction' || activity.isIncoming) return undefined;

  return statuses[normalizeHash(parseTxId(activity.id).hash)]
    ?? (activity.externalMsgHashNorm ? statuses[normalizeHash(activity.externalMsgHashNorm)] : undefined);
}

/**
 * The newest operation in progress and the newest that stopped or waits for the user. An operation has no banner while
 * its confirmation sends it and while a toast tells of its start or its completion. The banner shows once the toast
 * goes. One that failed or waits for the user keeps its banner, with its action, beside the toast, as does a close
 * filled in part, with Close the Rest, as on iOS and Android.
 */
export function selectOperationBannerKeys(
  global: GlobalState, { isFutures, isAddon, assetId, tokenId }: OperationBannerScope,
) {
  const accountState = selectCurrentAccountState(global);
  const addonOperations = selectIsAddonEnabled(global) ? getUiAddon()?.operations : undefined;
  const operations = accountState?.operations;
  const { trade } = global.perps;
  const successToastTarget = global.successToast?.target;
  const toastFeedback = selectPerpsToastFeedback(global);
  const banners = buildOperationBanners(
    accountState?.perpsOperations,
    accountState?.perpsReceipts,
    global.perps.hiddenOperationStates,
    trade?.step === 'progress' ? trade.operationId : undefined,
    successToastTarget?.type === 'perpsOperation' ? successToastTarget.operationId : undefined,
    toastFeedback?.phase === 'done' && !isPartialCloseToast(accountState?.perpsOperations, toastFeedback.operationId)
      ? toastFeedback.operationId
      : undefined,
    operations,
    addonOperations?.kinds,
    operations && addonOperations?.selectHeldIds(global, operations),
    selectCurrentAccountPerps(global)?.snapshot?.positions,
  );

  if (assetId) return banners.byAssetId[assetId];
  if (tokenId) return banners.byTokenId[tokenId];
  if (isAddon) return banners.addon;

  return isFutures ? banners.futures : banners.wallet;
}

function isPartialCloseToast(operations: Record<string, ApiPerpsOperation> | undefined, operationId: string) {
  const operation = operations?.[operationId];

  return Boolean(operation && isPerpsPartialClose(operation));
}

const buildOperationBanners = memoize((
  perpsOperations?: Record<string, ApiPerpsOperation>,
  perpsReceipts?: Record<string, PerpsOperationReceipt>,
  hiddenOperationStates?: Record<string, ApiPerpsOperation['state']>,
  sendingOperationId?: string,
  startToastOperationId?: string,
  resultToastOperationId?: string,
  operations?: ApiOperation[],
  addonKinds?: Record<string, UiAddonOperationKind>,
  addonHeldIds?: readonly string[],
  positions?: ApiPerpsAccountPosition[],
): OperationBanners => {
  const candidates = [
    ...buildPerpsBannerCandidates(
      perpsOperations,
      operations,
      perpsReceipts,
      hiddenOperationStates,
      [sendingOperationId, startToastOperationId, resultToastOperationId],
      positions,
    ),
    ...(operations && addonKinds
      ? buildLongOperationBannerCandidates(operations, addonKinds, ADDON_BANNER_KEY_PREFIX, addonHeldIds) : []),
    ...(operations
      ? buildLongOperationBannerCandidates(operations, CORE_OPERATION_KINDS, OPERATION_BANNER_KEY_PREFIX) : []),
  ].sort((a, b) => b.createdAt - a.createdAt);
  const banners: OperationBanners = { wallet: {}, futures: {}, addon: {}, byAssetId: {}, byTokenId: {} };

  candidates.forEach(({ key, slot, isFutures, isAddon, assetId, tokenIds }) => {
    banners.wallet[slot] ??= key;
    if (isFutures) banners.futures[slot] ??= key;
    if (isAddon) banners.addon[slot] ??= key;
    if (assetId) {
      banners.byAssetId[assetId] ??= {};
      banners.byAssetId[assetId][slot] ??= key;
    }
    tokenIds.forEach((tokenId) => {
      banners.byTokenId[tokenId] ??= {};
      banners.byTokenId[tokenId][slot] ??= key;
    });
  });

  // The slots are picked first, so a hidden banner leaves its slot empty rather than to an older operation
  const hiddenKeys = new Set(candidates.filter(({ isHidden }) => isHidden).map(({ key }) => key));
  if (hiddenKeys.size) {
    [
      banners.wallet, banners.futures, banners.addon,
      ...Object.values(banners.byAssetId), ...Object.values(banners.byTokenId),
    ]
      .forEach((keys) => dropHiddenKeys(keys, hiddenKeys));
  }

  return banners;
});

function buildPerpsBannerCandidates(
  operations: Record<string, ApiPerpsOperation> | undefined,
  longOperations: ApiOperation[] | undefined,
  receipts: Record<string, PerpsOperationReceipt> | undefined,
  hiddenOperationStates: Record<string, ApiPerpsOperation['state']> | undefined,
  followedOperationIds: (string | undefined)[],
  positions: ApiPerpsAccountPosition[] | undefined,
): BannerCandidate[] {
  // The order of a Futures route order shows as that operation, from its swap to its position, and never by itself
  const list = Object.values(operations ?? {}).filter((operation) => (
    operation.kind !== 'leverage' && !isPerpsOperationUnsent(operation) && !operation.routeOperationId
  ));

  return list.flatMap((operation) => {
    const { id, state, createdAt, assetId } = operation;
    if (state !== 'partial' && hiddenOperationStates?.[id] === state) return [];
    // A close filled in part offers to close the rest, which another order, a trigger or another device may have done
    if (isPerpsPartialClose(operation) && positions && !positions.some((position) => position.assetId === assetId)) {
      return [];
    }

    let slot: BannerCandidate['slot'];
    if (isPerpsOperationUnderWay(operation)) {
      slot = 'inProgress';
    } else if (
      // An order whose long operation stopped at sending its proceeds stopped, whatever its own state says
      (isPerpsOperationStopped(operation) || getPerpsStoppedProceedsWithdrawal(operation, longOperations))
      && !list.some((other) => other.createdAt > createdAt)
    ) {
      slot = 'stopped';
    } else {
      return [];
    }

    return [{
      key: `${PERPS_BANNER_KEY_PREFIX}${id}`,
      createdAt,
      slot,
      isFutures: true,
      assetId: assetId === PERPS_BALANCE_ASSET_ID ? undefined : assetId,
      tokenIds: getPerpsOperationTokenIds(operation, receipts?.[id]?.quote),
      isHidden: followedOperationIds.includes(id),
    }];
  });
}

/**
 * The long operations of some kinds, the addon's or the app's own. One that waits for the user takes the `stopped`
 * slot, which holds what needs the user, and one that stopped has no banner once a later operation of its kind exists.
 * One that trades a Futures market shows on the Futures screen and on the page of the market too.
 */
function buildLongOperationBannerCandidates(
  operations: ApiOperation[],
  kinds: Record<string, UiAddonOperationKind>,
  keyPrefix: string,
  heldIds: readonly string[] = [],
): BannerCandidate[] {
  const list = operations.filter(({ kind }) => kinds[kind]);

  return list.flatMap((operation) => {
    const { id, kind, state, createdAt } = operation;

    let slot: BannerCandidate['slot'];
    if (state === 'needsAuthorization') {
      slot = 'stopped';
    } else if (isOperationUnderWay(operation)) {
      slot = 'inProgress';
    } else if (operation.isOutcomePending || (
      isOperationStopped(operation) && !list.some((other) => other.kind === kind && other.createdAt > createdAt)
    )) {
      // One whose outcome is pending looks stopped, and stays until the backend knows how it ended
      slot = 'stopped';
    } else {
      return [];
    }

    const assetId = kinds[kind].getFuturesAssetId?.(operation);

    return [{
      key: `${keyPrefix}${id}`,
      createdAt,
      slot,
      isFutures: assetId !== undefined,
      isAddon: keyPrefix === ADDON_BANNER_KEY_PREFIX,
      assetId,
      tokenIds: kinds[kind].getTokenIds(operation),
      isHidden: heldIds.includes(id),
    }];
  });
}

function dropHiddenKeys(keys: OperationBannerKeys, hiddenKeys: Set<string>) {
  if (keys.inProgress && hiddenKeys.has(keys.inProgress)) delete keys.inProgress;
  if (keys.stopped && hiddenKeys.has(keys.stopped)) delete keys.stopped;
}

function getPerpsOperationTokenIds({ kind }: ApiPerpsOperation, quote?: ApiPerpsQuote) {
  if (isPerpsMarginChange(kind)) return MEMO_EMPTY_ARRAY;
  if (kind !== 'open' && kind !== 'increase') return [ARBITRUM_USDC_MAINNET.tokenId];
  if (!quote || quote.funding === 'balance') return MEMO_EMPTY_ARRAY;

  return [quote.swapDeposit?.tokenId ?? ARBITRUM_USDC_MAINNET.tokenId];
}

/**
 * A transfer reads as failed only when its operation stopped before the deposit went through. A deposit that went
 * through keeps its own status, whatever stopped after it.
 */
const buildActivityOperationStatuses = memoize((
  perpsOperations?: Record<string, ApiPerpsOperation>,
  hiddenOperationStates?: Record<string, ApiPerpsOperation['state']>,
  operations?: ApiOperation[],
  getActivityId?: (operation: ApiOperation) => string | undefined,
): ActivityOperationStatuses | undefined => {
  const statuses: ActivityOperationStatuses = {};

  Object.values(perpsOperations ?? {}).forEach((operation) => {
    const { depositTxHash, id, state } = operation;
    if (!depositTxHash || hiddenOperationStates?.[id] === state) return;

    const record = findPerpsOrderOperation(operation, operations);
    if (isPerpsOperationUnderWay(operation) || getPerpsUncertainStep(operation, operations)) {
      statuses[normalizeHash(depositTxHash)] = 'pending';
    } else if (isPerpsOperationStopped(operation) && !(record && isOperationDepositDone(record))) {
      statuses[normalizeHash(depositTxHash)] = 'failed';
    }
  });

  // Futures orders are also in `operations`, but their statuses come from `perpsOperations`
  operations?.forEach((operation) => {
    const activityId = getActivityId?.(operation);
    if (!activityId) return;

    const hash = normalizeHash(parseTxId(activityId).hash);
    if (isOperationGoingOn(operation)) {
      statuses[hash] = 'pending';
    } else if (isOperationStopped(operation) && !isOperationDepositDone(operation)) {
      statuses[hash] = 'failed';
    }
  });

  return Object.keys(statuses).length ? statuses : undefined;
});

function normalizeHash(hash: string) {
  return hash.startsWith(EVM_HASH_PREFIX) ? hash.toLowerCase() : hash;
}
