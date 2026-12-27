import type { FallbackPollingOptions } from '../../../common/polling/fallbackPollingScheduler';
import type { WalletWatcher } from '../../../common/websocket/abstractWsClient';
import type { ApiNetwork, ApiNft } from '../../../types';

import { createCallbackManager } from '../../../../util/callbacks';
import { logDebug } from '../../../../util/logs';
import { FallbackPollingScheduler } from '../../../common/polling/fallbackPollingScheduler';
import { parseSolTx } from '../activities';
import { fetchNftByAddress, streamAllAccountNfts } from '../nfts';
import { getHeliusSocket } from './socket';

export type OnNftUpdate = (params:
  { direction: 'set'; nfts: ApiNft[]; hasNewNfts?: boolean; isFullLoading: boolean; streamedAddresses?: string[] }
  | { direction: 'send'; nftAddress: string; newOwner: string }
  | { direction: 'receive'; nft: ApiNft }
) => void;

export type OnLoadingChange = (isLoading: boolean) => void;

/**
 * Streams NFT-related updates and fetches resources in order of event, then exposes ready-to-use structures
 */
export class NftStream {
  #accountId: string;
  #network: ApiNetwork;
  #address: string;
  #persistedNftAddresses = new Set<string>();

  #walletWatcher: WalletWatcher;

  #fallbackPollingScheduler: FallbackPollingScheduler;

  #updateListeners = createCallbackManager<OnNftUpdate>();
  #loadingListeners = createCallbackManager<OnLoadingChange>();

  #abortController?: AbortController;
  #isDestroyed = false;
  #ignoreNextPollPreCheck = false;
  #walletStatus: 'active' | 'inactive' | undefined = undefined;

  constructor(
    network: ApiNetwork,
    address: string,
    accountId: string,
    fallbackPollingOptions: FallbackPollingOptions,
  ) {
    this.#accountId = accountId;
    this.#network = network;
    this.#address = address;

    this.#walletWatcher = getHeliusSocket(network).watchWallets(
      [{ address, chain: 'solana' }],
      {
        onConnect: this.#handleSocketConnect,
        onDisconnect: this.#handleSocketDisconnect,
        onNftUpdated: this.#handleSocketChangeNfts,
      },
    );

    this.#fallbackPollingScheduler = new FallbackPollingScheduler(
      this.#poll,
      this.#walletWatcher.isConnected,
      fallbackPollingOptions,
    );
  }

  public onUpdate(callback: OnNftUpdate) {
    return this.#updateListeners.addCallback(callback);
  }

  public onLoadingChange(callback: OnLoadingChange) {
    return this.#loadingListeners.addCallback(callback);
  }

  public destroy() {
    this.#isDestroyed = true;
    this.#abortController?.abort();
    this.#walletWatcher.destroy();
    this.#fallbackPollingScheduler.destroy();
  }

  #handleSocketConnect = () => {
    this.#fallbackPollingScheduler.onSocketConnect();
  };

  #handleSocketDisconnect = () => {
    this.#fallbackPollingScheduler.onSocketDisconnect();
  };

  #handleSocketChangeNfts = async (params: { signature: string }) => {
    if (this.#isDestroyed) return;
    this.#fallbackPollingScheduler.onSocketMessage();
    this.#markWalletActive();

    const parsedTx = await parseSolTx(this.#network, params.signature);
    const moves = parsedTx?.nftMoves.filter(({ fromAddress, toAddress }) => {
      return fromAddress === this.#address || toAddress === this.#address;
    }) ?? [];

    if (moves.length !== 1) {
      // Can't determine exact NFT change from this transaction - trigger a full poll
      // instead of the expensive inline `getAccountNfts`. `forceImmediatePoll` is throttled
      // by `minPollDelay`, so rapid-fire socket events won't cause duplicate scans.
      this.#ignoreNextPollPreCheck = true;
      this.#fallbackPollingScheduler.forceImmediatePoll();
      return;
    }

    const [{ address: nftAddress, toAddress }] = moves;
    if (toAddress === this.#address) {
      const received = await fetchNftByAddress(this.#network, nftAddress);
      this.#updateListeners.runCallbacks({
        direction: 'receive',
        nft: received,
      });
    } else {
      this.#updateListeners.runCallbacks({
        direction: 'send',
        nftAddress,
        newOwner: toAddress ?? '',
      });
    }
  };

  #poll = async () => {
    const streamedAddresses = new Set<string>();
    const ignorePreCheck = this.#ignoreNextPollPreCheck || this.#walletStatus === 'active';
    this.#ignoreNextPollPreCheck = false;
    let didComplete = false;
    let didFail = false;

    try {
      this.#abortController?.abort();
      this.#abortController = new AbortController();
      this.#loadingListeners.runCallbacks(true);

      await streamAllAccountNfts(this.#accountId, {
        signal: this.#abortController.signal,
        ignorePreCheck,
        onPreCheckResult: this.#handlePreCheckResult,
        onBatch: (batchNfts) => {
          const hasNewNfts = batchNfts.some((nft) => !this.#persistedNftAddresses.has(nft.address));
          batchNfts.forEach((nft) => streamedAddresses.add(nft.address));
          this.#updateListeners.runCallbacks({
            direction: 'set', nfts: batchNfts, hasNewNfts, isFullLoading: true,
          });
        },
      });

      if (this.#isDestroyed) return;

      this.#persistedNftAddresses = streamedAddresses;
      didComplete = true;
    } catch (err) {
      didFail = true;
      throw err;
    } finally {
      logDebug('nftStream.fullLoadFinal', {
        accountId: this.#accountId,
        chain: 'solana',
        streamedCount: streamedAddresses.size,
        didComplete,
        didFail,
        destroyed: this.#isDestroyed,
        aborted: this.#abortController?.signal.aborted,
      });

      if (!this.#isDestroyed) {
        this.#updateListeners.runCallbacks({
          direction: 'set',
          nfts: [],
          hasNewNfts: false,
          isFullLoading: false,
          streamedAddresses: didComplete ? [...streamedAddresses] : undefined,
        });
        this.#loadingListeners.runCallbacks(false);
      }
    }
  };

  #handlePreCheckResult = (isActive: boolean) => {
    if (!isActive && this.#walletStatus === 'active') return;

    this.#walletStatus = isActive ? 'active' : 'inactive';
  };

  #markWalletActive() {
    this.#walletStatus = 'active';
  }
}
