import type { PerformActionTransaction } from 'ethers';
import { JsonRpcProvider, Network } from 'ethers';

import type { EVMChain } from '../../../types';
import type { ApiNetwork } from '../../../types';

import { ENS_GATEWAY_URL } from '../../../../config';
import { fetchJson } from '../../../../util/fetch';
import withCache from '../../../../util/withCache';
import { EVM_CHAIN_IDS_BY_NETWORK_AND_CHAIN, EVM_RPC_URLS } from '../constants';

export class EvmRpcProvider extends JsonRpcProvider {
  /**
   * Reads a record that a contract keeps outside the chain (EIP-3668). The answer of the node names the URL to ask, so
   * Ethers would let it send the app to any address, a local one included. Only the gateway of ENS is asked.
   */
  override async ccipReadFetch(tx: PerformActionTransaction, callData: string, urls: string[]) {
    if (!urls.includes(ENS_GATEWAY_URL)) {
      throw new Error('A contract asked for a lookup outside the gateway of ENS');
    }

    const { data } = await fetchJson<{ data: string }>(ENS_GATEWAY_URL, undefined, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: callData.toLowerCase(), sender: tx.to?.toLowerCase() }),
      redirect: 'error',
    });

    return data;
  }
}

/**
 * The chain id is pinned so ethers never resolves it over the wire. Left to discover the network itself, its
 * bootstrap retries `eth_chainId` once a second with no backoff while the upstream is failing, and nine cached
 * providers then hold a standing ~9 rps against an evmapi that is already in trouble.
 */
export const getEvmProvider = withCache((network: ApiNetwork, chain: EVMChain) => {
  const chainId = EVM_CHAIN_IDS_BY_NETWORK_AND_CHAIN[network]?.[chain];

  return new EvmRpcProvider(
    `${EVM_RPC_URLS[network](chain)}/v2`,
    // A chain missing from the map is resolved over the network instead: that costs a round-trip, whereas throwing
    // on an absent constant would cost the whole import.
    chainId === undefined ? undefined : Network.from(chainId),
    chainId === undefined ? undefined : { staticNetwork: true },
  );
});

export type EvmProvider = JsonRpcProvider;
