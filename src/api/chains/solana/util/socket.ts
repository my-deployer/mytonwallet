import type {
  DefaultActivitiesUpdate,
  DefaultNftUpdateArgument,
  DefaultWatchedWallet,
  InMessageCallback,
} from '../../../common/websocket/abstractWsClient';
import type { ApiNetwork } from '../../../types';
import type { ClientSocketMessage, ServerSocketMessage, UnsubscribeMethod } from '../types';

import safeExec from '../../../../util/safeExec';
import { setCancellableTimeout } from '../../../../util/schedulers';
import withCache from '../../../../util/withCache';
import { AbstractWebsocketClient } from '../../../common/websocket/abstractWsClient';
import { SEC } from '../../../constants';
import { NETWORK_CONFIG, SOLANA_PROGRAM_IDS } from '../constants';

type Subscription = {
  type: 'native' | 'token-legacy' | 'token-2022' | 'nft';
  address: string;
  requestedAt: number;
  subId?: number;
};

const UNSUBSCRIBE_METHODS: Record<Subscription['type'], UnsubscribeMethod> = {
  native: 'accountUnsubscribe',
  'token-legacy': 'programUnsubscribe',
  'token-2022': 'programUnsubscribe',
  nft: 'logsUnsubscribe',
};

const PING_INTERVAL = 60 * SEC;

const PONG_TIMEOUT = 5 * SEC;

// Helius leaves `ping` unanswered, but answers an unsubscribe from a subscription that does not exist
const UNKNOWN_SUBSCRIPTION_ID = Number.MAX_SAFE_INTEGER;

class HeliusSocket extends AbstractWebsocketClient<
  ClientSocketMessage,
  ServerSocketMessage,
  DefaultWatchedWallet,
  DefaultActivitiesUpdate,
  DefaultNftUpdateArgument
> {
  #subscriptions = new Map<string, Subscription>();

  #stopPing?: NoneToVoidFunction;
  #cancelReconnect?: NoneToVoidFunction;

  constructor(network: ApiNetwork) {
    super(getSocketUrl(network));
  }

  protected handleSocketMessage: InMessageCallback<ServerSocketMessage> = (message) => {
    this.#cancelReconnect?.();

    if ('id' in message) {
      const sub = this.#subscriptions.get(message.id);
      if (!sub || sub.subId !== undefined) return;

      if ('error' in message) {
        this.#subscriptions.delete(message.id);
      } else if (typeof message.result === 'number') {
        sub.subId = message.result;
        this.#syncSubscription(message.id, sub);
      }
      return;
    }

    if (message.method === 'accountNotification') {
      const sub = Array.from(this.#subscriptions.values())
        .find((s) => s.subId === message.params.subscription && s.type === 'native');

      if (sub) {
        this.#notifyBalanceUpdate(sub.address, undefined, BigInt(message.params.result.value.lamports));
      }
    }

    if (message.method === 'programNotification') {
      const { info } = message.params.result.value.account.data.parsed;

      const sub = Array.from(this.#subscriptions.values())
        .find((s) => s.subId === message.params.subscription && (s.type === 'token-legacy' || s.type === 'token-2022'));

      if (sub) {
        this.#notifyBalanceUpdate(
          sub.address,
          info.mint,
          BigInt(info.tokenAmount.amount),
        );
      }
    }

    if (message.method === 'logsNotification') {
      const logs = message.params.result.value.logs;

      const hasNftOperation = logs.some((e) => {
        return !!SOLANA_PROGRAM_IDS.nft.find((program) => {
          if (e.includes(program)) {
            return true;
          }
        });
      });

      if (hasNftOperation) {
        const sub = Array.from(this.#subscriptions.values())
          .find((s) => s.subId === message.params.subscription && s.type === 'nft');

        if (sub) {
          this.#notifyNftsUpdate(sub.address, message.params.result.value.signature);
        }
      }
    }
  };

  #notifyBalanceUpdate(walletAddress: string, tokenAddress: string | undefined, balance: bigint) {
    for (const watcher of this.walletWatchers) {
      const { onBalanceUpdate } = watcher;

      if (!this.isWatcherReady(watcher) || !onBalanceUpdate) {
        continue;
      }

      if (watcher.wallets.some((wallet) => wallet.address === walletAddress)) {
        safeExec(() => onBalanceUpdate({ address: walletAddress, tokenAddress, balance, finality: 'confirmed' }));
      }
    }
  }

  #notifyNftsUpdate(walletAddress: string, signature: string) {
    for (const watcher of this.walletWatchers) {
      const { onNftUpdated } = watcher;
      if (this.isWatcherReady(watcher) && onNftUpdated && watcher.wallets.some((w) => w.address === walletAddress)) {
        safeExec(() => onNftUpdated({ signature }));
      }
    }
  }

  #syncSubscription(requestId: string, sub: Subscription) {
    // Keep pending requests until we can unsubscribe by server id, even if the last watcher has gone.
    if (sub.subId === undefined) return;

    let isNeeded = false;
    for (const watcher of this.walletWatchers) {
      const callback = sub.type === 'nft' ? watcher.onNftUpdated : watcher.onBalanceUpdate;
      if (!callback || !watcher.wallets.some((wallet) => wallet.address === sub.address)) continue;

      isNeeded = true;
      if (!watcher.isConnected) {
        watcher.isConnected = true;
        if (watcher.onConnect) safeExec(watcher.onConnect);
      }
    }

    if (!isNeeded) {
      this.socket!.send({
        jsonrpc: '2.0',
        id: `${requestId}-unsubscribe`,
        method: UNSUBSCRIBE_METHODS[sub.type],
        params: [sub.subId],
      });
      this.#subscriptions.delete(requestId);
    }
  }

  protected handleSocketConnect = () => {
    this.sendWatchedWalletsToSocket();

    this.#startPing();
  };

  protected handleSocketDisconnect = () => {
    this.#stopPing?.();
    this.#cancelReconnect?.();
    this.#subscriptions.clear();

    for (const watcher of this.walletWatchers) {
      if (watcher.isConnected) {
        watcher.isConnected = false;
        if (watcher.onDisconnect) safeExec(watcher.onDisconnect);
      }
    }
  };

  #startPing() {
    this.#stopPing?.();

    const pingIntervalId = setInterval(() => {
      // Retrying without an ACK could leave a duplicate subscription with an unknown server id.
      for (const sub of this.#subscriptions.values()) {
        if (sub.subId === undefined && Date.now() - sub.requestedAt >= 2 * PING_INTERVAL) {
          this.socket?.reconnect();
          return;
        }
      }

      this.sendWatchedWalletsToSocket();
      this.socket?.send({
        jsonrpc: '2.0',
        id: 'pingId',
        method: 'accountUnsubscribe',
        params: [UNKNOWN_SUBSCRIPTION_ID],
      });

      this.#cancelReconnect?.();
      this.#cancelReconnect = setCancellableTimeout(PONG_TIMEOUT, () => {
        this.socket?.reconnect();
      });
    }, PING_INTERVAL);

    this.#stopPing = () => clearInterval(pingIntervalId);
  }

  protected sendWatchedWalletsToSocket = () => {
    const subscribed = new Set<string>();
    for (const [requestId, sub] of this.#subscriptions) {
      this.#syncSubscription(requestId, sub);
      subscribed.add(`${sub.address}:${sub.type}`);
    }

    const subscribe = (address: string, type: Subscription['type']) => {
      const key = `${address}:${type}`;
      if (subscribed.has(key)) return;

      const requestId = `${this.currentUniqueId++}-${type}`;
      const sub = { address, type, requestedAt: Date.now() };
      subscribed.add(key);
      this.#subscriptions.set(requestId, sub);
      this.socket!.send(buildSocketSubscribeMessage(requestId, sub));
    };

    for (const watcher of this.walletWatchers) {
      for (const { address } of watcher.wallets) {
        if (watcher.onBalanceUpdate) {
          subscribe(address, 'native');
          subscribe(address, 'token-legacy');
          subscribe(address, 'token-2022');
        }
        if (watcher.onNftUpdated) {
          subscribe(address, 'nft');
        }
      }
    }
  };
}

export type { HeliusSocket };

function buildSocketSubscribeMessage(id: string, { address, type }: Subscription): ClientSocketMessage {
  if (type === 'native') {
    return {
      jsonrpc: '2.0',
      id,
      method: 'accountSubscribe',
      params: [
        address,
        {
          encoding: 'jsonParsed',
          commitment: 'confirmed',
        },
      ],
    };
  }
  if (type === 'nft') {
    return {
      jsonrpc: '2.0',
      id,
      method: 'logsSubscribe',
      params: [
        {
          mentions: [address],
        },
        {
          commitment: 'confirmed',
        },
      ],
    };
  }
  if (type === 'token-legacy' || type === 'token-2022') {
    return {
      jsonrpc: '2.0',
      id,
      method: 'programSubscribe',
      params: [
        SOLANA_PROGRAM_IDS.token[type === 'token-legacy' ? 0 : 1],
        {
          encoding: 'jsonParsed',
          commitment: 'confirmed',
          filters: [
            {
              memcmp: {
                offset: 32,
                bytes: address,
              },
            },
          ],
        },
      ],
    };
  }
  throw new Error('buildSocketSubscribeMessage: Unknown subscription type');
}

/** Returns a singleton (one constant instance per a network) */
export const getHeliusSocket = withCache((network: ApiNetwork) => {
  return new HeliusSocket(network);
});

function getSocketUrl(network: ApiNetwork) {
  const url = new URL(NETWORK_CONFIG[network].rpcUrl);
  url.protocol = 'wss:';

  return url;
}
