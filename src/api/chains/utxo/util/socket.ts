import type {
  DefaultNftUpdateArgument,
  InMessageCallback,
} from '../../../common/websocket/abstractWsClient';
import type { ApiNetwork, UTXOChain } from '../../../types';
import type { UtxoSocketClientMessage, UtxoSocketServerMessage, UtxoWatchedWallet } from '../types';

import safeExec from '../../../../util/safeExec';
import withCache from '../../../../util/withCache';
import { AbstractWebsocketClient } from '../../../common/websocket/abstractWsClient';
import { isSameUtxoAddress, toUtxoApiAddress } from '../address';
import { UTXO_RPC_URLS } from '../constants';

class UtxoSocket extends AbstractWebsocketClient<
  UtxoSocketClientMessage,
  UtxoSocketServerMessage,
  UtxoWatchedWallet,
  void,
  DefaultNftUpdateArgument
> {
  #network: ApiNetwork;
  #chain: UTXOChain;
  #pendingId?: string;
  #confirmedId?: string;

  constructor(network: ApiNetwork, chain: UTXOChain) {
    super(getSocketUrl(network, chain));
    this.#network = network;
    this.#chain = chain;
  }

  protected handleSocketMessage: InMessageCallback<UtxoSocketServerMessage> = ({ id, data, error }) => {
    if (id !== undefined && id !== this.#pendingId && id !== this.#confirmedId) return;
    if (error || data?.error || data?.subscribed === false) {
      if (id === undefined || id === this.#pendingId) this.#pendingId = undefined;
      this.#invalidateSubscription();
      return;
    }
    if (id === undefined) return;
    if (data?.subscribed === true && id === this.#pendingId) {
      this.#pendingId = undefined;
      this.#confirmedId = id;
      for (const watcher of this.walletWatchers) {
        if (watcher.isConnected || watcher.id > Number(id)) continue;
        watcher.isConnected = true;
        if (watcher.onConnect) safeExec(watcher.onConnect);
      }
    } else if (id === this.#confirmedId && data?.address && data.tx) {
      const { address } = data;
      for (const watcher of this.walletWatchers) {
        if (watcher.isConnected && watcher.onNewActivities && watcher.wallets.some((wallet) => (
          isSameUtxoAddress(this.#chain, this.#network, wallet.address, address)
        ))) {
          safeExec(watcher.onNewActivities);
        }
      }
    }
  };

  protected handleSocketConnect = () => {
    this.sendWatchedWalletsToSocket();
  };

  protected handleSocketDisconnect = () => {
    this.#pendingId = undefined;
    this.#invalidateSubscription();
  };

  #invalidateSubscription() {
    this.#confirmedId = undefined;
    for (const watcher of this.walletWatchers) {
      if (watcher.isConnected) {
        watcher.isConnected = false;
        if (watcher.onDisconnect) safeExec(watcher.onDisconnect);
      }
    }
  }

  protected sendWatchedWalletsToSocket = () => {
    if (!this.socket?.isConnected) return;
    const addresses = [...new Set(
      this.walletWatchers.flatMap((watcher) => watcher.wallets.map((wallet) => (
        toUtxoApiAddress(this.#chain, this.#network, wallet.address)
      ))),
    )];

    if (!addresses.length) return;
    this.#pendingId = String(this.currentUniqueId++);
    this.socket.send({
      id: this.#pendingId,
      method: 'subscribeAddresses',
      params: { addresses },
    });
  };
}

function getSocketUrl(network: ApiNetwork, chain: UTXOChain) {
  const url = new URL(UTXO_RPC_URLS[network](chain));
  url.protocol = 'wss:';

  return url;
}

export const getUtxoSocket = withCache((network: ApiNetwork, chain: UTXOChain) => {
  return new UtxoSocket(network, chain);
});

export type { UtxoSocket };
