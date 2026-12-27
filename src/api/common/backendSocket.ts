import type { InMessageCallback } from '../../util/reconnectingWebsocket';
import type {
  ApiChain,
  ApiClientSocketMessage,
  ApiNetwork,
  ApiNewActivitySocketMessage,
  ApiServerSocketMessage,
  ApiSocketEventType,
  ApiSubscribedSocketMessage,
  ApiUtxoActivityUpdateSocketMessage,
  ApiUtxoCoverageSocketMessage,
} from '../types';
import type { DefaultNftUpdateArgument } from './websocket/abstractWsClient';

import { BRILLIANT_API_BASE_URL } from '../../config';
import safeExec from '../../util/safeExec';
import withCache from '../../util/withCache';
import { AbstractWebsocketClient } from './websocket/abstractWsClient';
import { addBackendHeadersToSocketUrl } from './backend';
import { getBackendHold } from './backendHold';

const MAX_UTXO_ADDRESSES = 100;

interface ExtendedWatchedWallet {
  chain: ApiChain;
  events: ApiSocketEventType[];
  address: string;
  isActive?: boolean;
  cardWatch?: { key: string; onChange: NoneToVoidFunction };
  onCoverage?: (ready: boolean | undefined) => void;
}

export type ApiBackendActivitiesUpdate = {
  address: string;
  utxoActivityUpdate?: ApiUtxoActivityUpdateSocketMessage;
  isUtxoResync?: boolean;
};

/**
 * Connects to the My Wallet backend to passively listen to updates
 */
class BackendSocket extends AbstractWebsocketClient<
  ApiClientSocketMessage,
  ApiServerSocketMessage,
  ExtendedWatchedWallet,
  ApiBackendActivitiesUpdate,
  DefaultNftUpdateArgument
> {
  #coverageRequest?: number;
  #firstRequestAfterDisconnect = 0;
  #coverageSupported = false;
  #subscribedAddresses = new Set<string>();

  constructor(network: ApiNetwork) {
    super(getSocketUrl(network), getBackendHold);
  }

  protected handleSocketMessage: InMessageCallback<ApiServerSocketMessage> = (message) => {
    switch (message.type) {
      case 'cardChanged': {
        const watcher = this.walletWatchers.find(({ id }) => id === message.id);
        const watch = watcher?.wallets[0]?.cardWatch;
        if (watch) safeExec(watch.onChange);
        break;
      }
      case 'subscribed':
        this.#handleSubscribed(message);
        break;
      case 'utxoCoverage':
        this.#handleCoverage(message);
        break;
      case 'error':
        if (this.#coverageRequest !== undefined && (message.id === undefined || message.id === this.#coverageRequest)) {
          this.handleSocketDisconnect();
        }
        break;
      case 'newActivity':
        this.#handleNewActivity(message);
        break;
      case 'utxoActivityUpdate':
        this.#handleUtxoActivityUpdate(message);
        break;
    }
  };

  protected handleSocketConnect = () => {
    this.sendWatchedWalletsToSocket();
  };

  protected handleSocketDisconnect = () => {
    this.#coverageSupported = false;
    this.#coverageRequest = undefined;
    this.#firstRequestAfterDisconnect = this.currentUniqueId;
    for (const watcher of this.walletWatchers) {
      for (const wallet of watcher.wallets) wallet.onCoverage?.(false);
      if (watcher.isConnected) {
        watcher.isConnected = false;
        if (watcher.onDisconnect) safeExec(watcher.onDisconnect);
      }
    }
  };

  #handleCoverage(message: ApiUtxoCoverageSocketMessage) {
    if (!this.#coverageSupported || message.id !== this.#coverageRequest
      || !this.#subscribedAddresses.has(`${message.chain}:${message.address}`)) return;
    for (const watcher of this.walletWatchers) {
      if (!watcher.isConnected || watcher.id > message.id) continue;
      for (const wallet of watcher.wallets) {
        if (wallet.chain === message.chain && wallet.address === message.address) {
          wallet.onCoverage?.(message.ready === true);
        }
      }
    }
  }

  #handleSubscribed(message: ApiSubscribedSocketMessage) {
    // A superseded ACK can still unlock history sent before the replacement subscription took effect.
    const isCurrent = message.id === this.#coverageRequest;
    if (isCurrent) this.#coverageSupported = message.utxoCoverage === true;
    for (const watcher of this.walletWatchers) {
      // If message id < watcher id, then the watcher was created after the subscribe request was sent, therefore
      // the socket may be not subscribed to all the watcher addresses yet.
      if (message.id < watcher.id) {
        continue;
      }

      const [wallet] = watcher.wallets;
      if (wallet?.onCoverage) {
        if (message.id < this.#firstRequestAfterDisconnect) continue;
        if (!this.#subscribedAddresses.has(`${wallet.chain}:${wallet.address}`)) {
          watcher.isConnected = false;
          continue;
        }
        if (isCurrent && !this.#coverageSupported) wallet.onCoverage(false);
      }

      if (!watcher.isConnected) {
        watcher.isConnected = true;
        if (watcher.onConnect) safeExec(watcher.onConnect);
      }
    }
  }

  #handleNewActivity(message: ApiNewActivitySocketMessage) {
    const messageAddresses = new Set(message.addresses);

    for (const { wallets, isConnected, onNewActivities } of this.walletWatchers) {
      // Even though the socket may already listen to some wallet addresses, we promise the class users to trigger the
      // onNewActivity callback only in the connected state.
      if (!isConnected || !onNewActivities) {
        continue;
      }

      for (const wallet of wallets) {
        const doesWalletMatch = (
          wallet.chain === message.chain
          && messageAddresses.has(wallet.address)
          && wallet.events.includes('activity')
        );

        if (doesWalletMatch) {
          safeExec(() => onNewActivities({
            address: wallet.address,
            ...(wallet.onCoverage && message.blockId === 0 && { isUtxoResync: true }),
          }));
        }
      }
    }
  }

  #handleUtxoActivityUpdate(message: ApiUtxoActivityUpdateSocketMessage) {
    for (const { wallets, isConnected, onNewActivities } of this.walletWatchers) {
      if (!isConnected || !onNewActivities) {
        continue;
      }

      for (const wallet of wallets) {
        const doesWalletMatch = (
          wallet.chain === message.chain
          && wallet.address === message.address
          && wallet.events.includes('activity')
        );

        if (doesWalletMatch) {
          safeExec(() => onNewActivities({ address: wallet.address, utxoActivityUpdate: message }));
        }
      }
    }
  }

  protected sendWatchedWalletsToSocket = () => {
    // It's necessary to collect the watched addresses synchronously with locking the request id.
    // It makes sure that all the watchers with ids < the response id will be subscribed.
    const wallets = this.#getWatchedAddresses(['activity']);
    const isUtxo = wallets.some((wallet) => wallet.onCoverage);
    const addresses = isUtxo ? this.#selectUtxoAddresses(wallets) : wallets;
    const watcher = this.walletWatchers.find(({ wallets }) => wallets[0]?.cardWatch);
    const cardWatch = watcher?.wallets[0].cardWatch;
    const requestId = this.currentUniqueId++;
    this.#coverageRequest = isUtxo ? requestId : undefined;
    this.#coverageSupported = false;

    // It's necessary to send a `subscribe` request on every `#sendWatchedWalletsToSocket` call, even if the list of
    // addresses hasn't changed. Otherwise, the mechanism turning `isConnected` to `true` in the watchers will break if
    // a new watcher containing only existing addresses is added.
    this.socket!.send({
      type: 'subscribe',
      ...(watcher && cardWatch && { cardWatch: { id: watcher.id, key: cardWatch.key } }),
      ...(isUtxo && { utxoCoverage: true }),
      id: requestId,
      addresses: addresses.map(({ chain, address }) => ({
        chain,
        address,
        events: ['activity'],
      })),
    });
  };

  #selectUtxoAddresses(wallets: ExtendedWatchedWallet[]) {
    const selected = new Map<string, ExtendedWatchedWallet>();
    // Preserve the active wallet's history when many inactive addresses exceed the server's per-socket limit.
    wallets.sort((a, b) => Number(Boolean(b.isActive)) - Number(Boolean(a.isActive)));
    for (const wallet of wallets) {
      const key = `${wallet.chain}:${wallet.address}`;
      if (selected.size < MAX_UTXO_ADDRESSES) selected.set(key, wallet);
      wallet.onCoverage?.(selected.has(key) ? undefined : false);
    }
    this.#subscribedAddresses = new Set(selected.keys());
    return [...selected.values()];
  }

  #getWatchedAddresses(events: ApiSocketEventType[]) {
    return this.walletWatchers.flatMap((watcher) => watcher.wallets.filter((wallet) => (
      wallet.events.some((event) => events.includes(event))
    )));
  }
}

function getSocketUrl(network: ApiNetwork) {
  const url = new URL(BRILLIANT_API_BASE_URL);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  url.pathname += `${network === 'testnet' ? 'testnet/' : ''}ws`;
  addBackendHeadersToSocketUrl(url);
  return url;
}

/** Returns a singleton (one constant instance per a network) */
export const getBackendSocket = withCache((network: ApiNetwork) => {
  return new BackendSocket(network);
});

/** UTXO confirmation tracking uses the same protocol but a separate connection, because each subscribe replaces all watched addresses. */
export const getUtxoBackendSocket = withCache((network: ApiNetwork) => {
  return new BackendSocket(network);
});

export type { BackendSocket };
