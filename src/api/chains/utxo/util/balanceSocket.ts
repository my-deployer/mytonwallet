import type { WalletWatcher } from '../../../common/websocket/abstractWsClient';
import type { ApiNetwork, UTXOChain } from '../../../types';
import type { UtxoSocket } from './socket';

import { throttle } from '../../../../util/schedulers';
import { UTXO_EDGE_CACHE_MS } from '../constants';
import { getUtxoSocket } from './socket';

const COVERAGE_TIMEOUT_MS = 1500;
// A reconnect inside the edge's 10 s cache lifetime can replay the last pre-gap balance and history.
const RECOVERY_DELAY_MS = UTXO_EDGE_CACHE_MS + 1000;

// An inactive wallet reads no history. Its first active reads can still hit the pre-event cache.
const inactiveSignals = new Map<string, number>();

export type SnapshotScope = 'balance' | 'both' | 'recovery';

export interface BalanceSignals {
  isConnected: () => boolean;
  onSubscribed: (readHistory: NoneToVoidFunction) => void;
  onCoverage: (ready: boolean | undefined) => void;
  onChange: (withHistory: boolean, isResync?: boolean) => boolean;
}

interface BalanceSocketOptions {
  accountId: string;
  isActive: boolean;
  watchBackend: (signals: BalanceSignals) => NoneToVoidFunction;
  refresh: (isCurrent: () => boolean, scope: SnapshotScope) => void;
}

export function createUtxoBalanceSocket(
  network: ApiNetwork,
  chain: UTXOChain,
  { accountId, isActive, watchBackend, refresh }: BalanceSocketOptions,
): Pick<UtxoSocket, 'watchWallets'> {
  return {
    watchWallets(wallets, callbacks = {}) {
      const key = `${accountId}:${chain}:${wallets[0].address}`;
      let direct: WalletWatcher | undefined;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let recovery: ReturnType<typeof setTimeout> | undefined;
      let covered = false;
      let destroyed = false;
      let generation = 0;
      let pending: SnapshotScope | undefined;
      let pendingHistory: NoneToVoidFunction | undefined;

      function markInactiveSignal() {
        if (isActive) return;
        const now = Date.now();
        for (const [id, expiry] of inactiveSignals) {
          if (expiry > now) break;
          inactiveSignals.delete(id);
        }
        inactiveSignals.delete(key);
        inactiveSignals.set(key, now + UTXO_EDGE_CACHE_MS);
      }

      const flush = throttle((version: number) => {
        const isCurrent = () => !destroyed && generation === version;
        if (!isCurrent()) return;
        const readHistory = pendingHistory;
        pendingHistory = undefined;
        const scope = pending;
        pending = undefined;
        if (scope) refresh(isCurrent, readHistory && scope === 'balance' ? 'both' : scope);
        else readHistory?.();
      }, 100, false);

      function requestSnapshot(scope: SnapshotScope) {
        if (!pending || scope === 'recovery' || pending === 'balance') pending = scope;
        flush(generation);
      }

      function disconnect() {
        clearTimeout(recovery);
        generation++;
        pending = undefined;
        callbacks.onDisconnect?.();
      }

      function scheduleRecovery() {
        clearTimeout(recovery);
        recovery = setTimeout(() => {
          recovery = undefined;
          requestSnapshot('recovery');
        }, RECOVERY_DELAY_MS);
      }

      function connect() {
        requestSnapshot(generation && covered ? 'both' : 'balance');
        if (generation || (isActive && (inactiveSignals.get(key) ?? 0) > Date.now())) scheduleRecovery();
      }

      function useDirect() {
        if (destroyed || direct) return;
        if (covered) disconnect();
        covered = false;
        direct = getUtxoSocket(network, chain).watchWallets(wallets, {
          onConnect: connect,
          onDisconnect: disconnect,
          onNewActivities: () => {
            markInactiveSignal();
            requestSnapshot('both');
            scheduleRecovery();
          },
        });
      }

      function onCoverage(ready: boolean | undefined) {
        if (destroyed) return;
        if (ready === undefined) {
          timeout ??= setTimeout(useDirect, COVERAGE_TIMEOUT_MS);
          return;
        }
        clearTimeout(timeout);
        timeout = undefined;
        if (!ready) {
          useDirect();
        } else if (!covered) {
          if (direct?.isConnected) generation++;
          direct?.destroy();
          direct = undefined;
          covered = true;
          connect();
        }
      }

      onCoverage(undefined);
      const isConnected = () => covered || Boolean(direct?.isConnected);
      const stop = watchBackend({
        isConnected,
        onCoverage,
        onSubscribed(readHistory) {
          if (!generation && !direct) {
            readHistory();
            return;
          }
          // A reconnect can send subscribed and coverage in the same burst. Only coverage also wakes balances.
          pendingHistory = readHistory;
          flush(generation);
        },
        onChange(withHistory, isResync) {
          if (covered && isResync && recovery !== undefined) return true;
          markInactiveSignal();
          if (covered) requestSnapshot(withHistory ? 'both' : 'balance');
          return covered;
        },
      });
      return {
        get isConnected() {
          return isConnected();
        },
        destroy() {
          destroyed = true;
          clearTimeout(timeout);
          clearTimeout(recovery);
          direct?.destroy();
          stop();
        },
      };
    },
  };
}
