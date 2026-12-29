import type {
  ApiAccountWithChain,
  ApiActivity,
  ApiActivityTimestamps,
  ApiBalanceByTokenId,
  OnApiUpdate,
  OnUpdatingStatusChange,
} from '../../types';

import { TRX } from '../../../config';
import { parseAccountId } from '../../../util/account';
import { areDeepEqual } from '../../../util/areDeepEqual';
import isEmptyObject from '../../../util/isEmptyObject';
import { logDebugError } from '../../../util/logs';
import { setCancellableTimeout } from '../../../util/schedulers';
import { buildTokenId } from '../../../util/tokenId';
import { getTokenIds } from './util/tokens';
import { fetchStoredWallet } from '../../common/accounts';
import { setupInactiveChainPolling } from '../../common/polling/setupInactiveChainPolling';
import { activeWalletTiming, withDoubleCheck } from '../../common/polling/utils';
import { WalletPolling } from '../../common/polling/walletPolling';
import { swapReplaceActivities } from '../../common/swap';
import { txCallbacks } from '../../common/txCallbacks';
import { FIRST_TRANSACTIONS_LIMIT, MINUTE, SEC } from '../../constants';
import { isBackendTransportEnabled } from '../../transport/config';
import { getTokenActivitySlice, mergeActivities } from './activities';
import { NETWORK_CONFIG } from './constants';
import { fetchTronSigners, getTrc20Balance, getWalletBalance } from './wallet';

import { getBackendTransportSdk } from '../../transport/BackendTransportSdk';

const DOUBLE_CHECK_ACTIVITY_PAUSE = 3 * SEC;
const SIGNERS_RETRY_DELAY = 15 * SEC;

const activeTronWalletTiming = {
  ...activeWalletTiming,
  // The backend socket reports activities without balance updates
  forcedPollingPeriod: { focused: MINUTE, notFocused: 2 * MINUTE },
};

export function setupActivePolling(
  accountId: string,
  account: ApiAccountWithChain<'tron'>,
  onUpdate: OnApiUpdate,
  onUpdatingStatusChange: OnUpdatingStatusChange,
  newestActivityTimestamps: ApiActivityTimestamps,
  shouldResetBalances?: boolean,
): NoneToVoidFunction {
  // Under the backend transport the backend watches the wallet, and sends what the pollings below read by themselves
  if (isBackendTransportEnabled()) {
    const { tron } = getBackendTransportSdk(parseAccountId(accountId).network);

    return tron.onEvent(accountId, 'account', ({ isMultisig, canSignAlone, canOthersSpend }) => {
      onUpdate({
        type: 'updateAccount',
        accountId,
        chain: 'tron',
        isMultisig: canSignAlone === undefined ? isMultisig : !canSignAlone,
        canOthersSpend,
      });
    });
  }

  const { address } = account.byChain.tron;

  const balancePolling = setupBalancePolling(
    accountId,
    address,
    onUpdate,
    onUpdatingStatusChange.bind(undefined, 'balance'),
  );
  const activityPolling = setupActivityPolling(
    accountId,
    newestActivityTimestamps,
    onUpdate,
    onUpdatingStatusChange.bind(undefined, 'activities'),
  );
  const signersPolling = setupSignersPolling(
    accountId,
    address,
    onUpdate,
  );

  const activityDoubleCheck = withDoubleCheck(
    [DOUBLE_CHECK_ACTIVITY_PAUSE],
    () => activityPolling.update(),
  );

  let isFirstUpdate = true;

  async function handleUpdate(isConfident: boolean) {
    if (isConfident || isFirstUpdate) {
      const [hasBalanceChanged, hadActivities] = await Promise.all([
        balancePolling.update(),
        activityPolling.update(),
        signersPolling.update(),
      ]);
      // If the balance has changed, but no new activity has arrived, it means that the socket was triggered before the API
      // had time to index the transaction (for example, when activating new wallets). Try again after a short delay.
      if (isConfident && hasBalanceChanged && !hadActivities) {
        await activityDoubleCheck.run();
      }
    } else {
      // Legacy (timer) polling mode.
      // The balance is checked before the activities, because the backend throttling for balance is much looser.
      const hasBalanceChanged = await balancePolling.update();
      if (hasBalanceChanged) {
        await Promise.all([
          activityPolling.update(),
          signersPolling.update(),
        ]);
      }
    }

    isFirstUpdate = false;
  }

  const walletPolling = new WalletPolling({
    chain: 'tron',
    network: parseAccountId(accountId).network,
    address,
    pollingOptions: activeTronWalletTiming,
    onUpdate: handleUpdate,
  });

  return () => {
    walletPolling.destroy();
    activityDoubleCheck.cancel();
    signersPolling.destroy();
  };
}

function setupBalancePolling(
  accountId: string,
  address: string,
  onUpdate: OnApiUpdate,
  onUpdatingStatusChange?: (isUpdating: boolean) => void,
) {
  const { network } = parseAccountId(accountId);
  const { usdtAddress } = NETWORK_CONFIG[network];
  const usdtTokenId = buildTokenId('tron', usdtAddress);

  let balances: ApiBalanceByTokenId | undefined;

  /** Returns `true` if the balances have changed since the last update */
  async function update() {
    onUpdatingStatusChange?.(true);

    try {
      const [trxBalance, usdtBalance] = await Promise.all([
        getWalletBalance(network, address),
        getTrc20Balance(network, usdtAddress, address),
      ]);
      const newBalances = {
        [TRX.tokenId]: trxBalance,
        [usdtTokenId]: usdtBalance,
      };
      const hasChanged = !areDeepEqual(balances, newBalances);
      balances = newBalances;

      if (hasChanged) {
        onUpdate({
          type: 'updateBalances',
          accountId,
          chain: 'tron',
          balances,
        });
      }

      return hasChanged;
    } catch (err) {
      logDebugError('setupBalancePolling update', err);
    } finally {
      onUpdatingStatusChange?.(false);
    }

    return false;
  }

  return { update };
}

function setupSignersPolling(
  accountId: string,
  address: string,
  onUpdate: OnApiUpdate,
) {
  const { network } = parseAccountId(accountId);
  let signers: Awaited<ReturnType<typeof fetchTronSigners>> | undefined;
  let cancelRetry: NoneToVoidFunction | undefined;
  let isDestroyed = false;
  let lastReadId = 0;

  async function update() {
    cancelRetry?.();
    const readId = ++lastReadId;
    // A retry can overlap an update, and a slower older read must not replace the result of a newer one
    const isOutdated = () => isDestroyed || readId !== lastReadId;

    try {
      const newSigners = await fetchTronSigners(network, address);
      if (isOutdated()) return false;

      const hasChanged = !areDeepEqual(signers, newSigners);
      signers = newSigners;

      if (hasChanged) {
        onUpdate({
          type: 'updateAccount',
          accountId,
          chain: 'tron',
          ...newSigners,
        });
      }

      return hasChanged;
    } catch (err) {
      logDebugError('setupSignersPolling update', err);
      if (!isOutdated()) {
        cancelRetry = setCancellableTimeout(SIGNERS_RETRY_DELAY, update);
      }
      return false;
    }
  }

  return {
    update,
    destroy() {
      isDestroyed = true;
      cancelRetry?.();
    },
  };
}

function setupActivityPolling(
  accountId: string,
  newestActivityTimestamps: ApiActivityTimestamps,
  onUpdate: OnApiUpdate,
  onUpdatingStatusChange: (isUpdating: boolean) => void,
) {
  const { network } = parseAccountId(accountId);
  const tokenIds = getTokenIds(network);

  async function update() {
    onUpdatingStatusChange(true);

    try {
      if (isEmptyObject(newestActivityTimestamps)) {
        newestActivityTimestamps = await loadInitialActivities(accountId, tokenIds, onUpdate);
        return false;
      } else {
        const { timestamps, hadActivities } = await loadNewActivities(
          accountId, newestActivityTimestamps, tokenIds, onUpdate,
        );
        newestActivityTimestamps = timestamps;
        return hadActivities;
      }
    } catch (err) {
      logDebugError('setupActivityPolling update', err);
      return false;
    } finally {
      onUpdatingStatusChange(false);
    }
  }

  return { update };
}

export function setupInactivePolling(
  accountId: string,
  account: ApiAccountWithChain<'tron'>,
  onUpdate: OnApiUpdate,
): NoneToVoidFunction {
  if (isBackendTransportEnabled()) {
    return () => {};
  }

  const { network } = parseAccountId(accountId);
  const { address } = account.byChain.tron;

  const balancePolling = setupBalancePolling(accountId, address, onUpdate);

  return setupInactiveChainPolling('tron', network, address, balancePolling.update);
}

async function loadInitialActivities(
  accountId: string,
  tokenIds: string[],
  onUpdate: OnApiUpdate,
) {
  try {
    const { network } = parseAccountId(accountId);
    const { address } = await fetchStoredWallet(accountId, 'tron');
    const result: ApiActivityTimestamps = {};
    const byTokenId: Record<string, ApiActivity[]> = {};
    let mainHistoryHasMore = false;

    await Promise.all(tokenIds.map(async (tokenId) => {
      const slice = await getTokenActivitySlice(
        network, address, tokenId, undefined, undefined, FIRST_TRANSACTIONS_LIMIT,
      );
      mainHistoryHasMore ||= slice.hasMore;

      const activities = await swapReplaceActivities(accountId, slice.activities, tokenId, true);

      result[tokenId] = activities[0]?.timestamp;
      byTokenId[tokenId] = activities;
    }));

    const mainActivities = mergeActivities(byTokenId);

    mainActivities.slice().reverse().forEach((transaction) => {
      txCallbacks.runCallbacks(transaction);
    });

    onUpdate({
      type: 'initialActivities',
      chain: 'tron',
      accountId,
      mainActivities,
      mainHistoryHasMore,
      byTokenId,
    });

    return result;
  } catch (err) {
    // Ensure `areInitialActivitiesLoaded.tron = true` even on failure so
    // `waitInitialActivityLoading` unblocks and other chains stay visible.
    onUpdate({
      type: 'initialActivities',
      chain: 'tron',
      accountId,
      mainActivities: [],
      byTokenId: {},
    });
    throw err;
  }
}

async function loadNewActivities(
  accountId: string,
  newestActivityTimestamps: ApiActivityTimestamps,
  tokenIds: string[],
  onUpdate: OnApiUpdate,
): Promise<{ timestamps: ApiActivityTimestamps; hadActivities: boolean }> {
  const { network } = parseAccountId(accountId);
  const { address } = await fetchStoredWallet(accountId, 'tron');
  const result: ApiActivityTimestamps = {};
  const byTokenId: Record<string, ApiActivity[]> = {};

  await Promise.all(tokenIds.map(async (tokenId) => {
    let newestActivityTimestamp = newestActivityTimestamps[tokenId];
    const { activities } = await getTokenActivitySlice(
      network, address, tokenId, undefined, newestActivityTimestamp, FIRST_TRANSACTIONS_LIMIT,
    );

    newestActivityTimestamp = activities[0]?.timestamp ?? newestActivityTimestamp;
    result[tokenId] = newestActivityTimestamp;
    byTokenId[tokenId] = activities;
  }));

  let activities = mergeActivities(byTokenId);

  activities = await swapReplaceActivities(accountId, activities, undefined, true, undefined, 'live');

  activities.slice().reverse().forEach((activity) => {
    txCallbacks.runCallbacks(activity);
  });

  if (activities.length > 0) {
    onUpdate({
      type: 'newActivities',
      chain: 'tron',
      activities,
      accountId,
    });
  }

  return { timestamps: result, hadActivities: activities.length > 0 };
}
