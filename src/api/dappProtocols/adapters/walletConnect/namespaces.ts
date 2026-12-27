import type { WalletKitTypes } from '@reown/walletkit';
import type { AuthTypes, ProposalTypes, Verify } from '@walletconnect/types';
import { getChainsFromRequiredNamespaces, normalizeNamespaces } from '@walletconnect/utils';

import type { ApiNetwork, EVMChain } from '../../../types';
import type { StoredSessionChain } from '../../storage';
import type { DappConnectionRequest, DappConnectionRequestChain } from '../../types';
import type { DappProtocolType } from '../../types';
import type { ChainId, WalletConnectSessionProposal } from './types';
import { ApiTransactionError } from '../../../types';
import { CHAIN_IDS, CHAIN_IDS_BY_CHAIN, EVM_CHAIN_IDS } from './types';

import { fetchStoredAccount } from '../../../common/accounts';
import { ApiBaseError } from '../../../errors';

const EVM_CHAIN_NAMES: ReadonlySet<string> = /* @__PURE__ */ new Set(
  /* @__PURE__ */ Object.values(EVM_CHAIN_IDS).map((entry) => entry.chain),
);

const WALLET_CONNECT_EVM_AUTH_METHODS = [
  'personal_sign',
  'eth_sign',
  'eth_signTypedData',
  'eth_signTypedData_v4',
  'eth_sendTransaction',
  'eth_signTransaction',
  'wallet_getCapabilities',
] as const;

const WALLET_CONNECT_SOLANA_AUTH_METHODS = [
  'solana_signMessage',
  'solana_signTransaction',
  'solana_signAllTransactions',
  'solana_signAndSendTransaction',
] as const;

export const WALLET_CONNECT_SUPPORTED_AUTH_METHODS = [
  ...WALLET_CONNECT_EVM_AUTH_METHODS,
  ...WALLET_CONNECT_SOLANA_AUTH_METHODS,
];

/** Reverse lookup: (EVM chain, network) → CAIP-2 `eip155:*` id used in WalletConnect. */
export function getEip155Caip2ForEvmChain(chain: EVMChain, network: ApiNetwork): string | undefined {
  for (const [caip2, entry] of Object.entries(EVM_CHAIN_IDS)) {
    if (entry.chain === chain && entry.network === network) {
      return caip2;
    }
  }
  return undefined;
}

/**
 * Extract session chains from WalletConnect namespaces, including a chain named by a CAIP-2 key such as `eip155:1`
 */
export function namespacesToSessionChains(
  namespaces: ProposalTypes.RequiredNamespaces,
) {
  const chains: ChainId[] = [];

  for (const [ns, config] of Object.entries(normalizeNamespaces(namespaces))) {
    const chainVariants = CHAIN_IDS_BY_CHAIN[ns];

    for (const chain of config?.chains || []) {
      if (chainVariants?.[chain]) {
        chains.push({
          chain: chainVariants[chain].chain,
          network: chainVariants[chain].network,
        });
      }
    }
  }

  return chains;
}

export function authPayloadChainsToSessionChains(chains: string[]): ChainId[] {
  const sessionChains: ChainId[] = [];

  for (const caip2 of chains) {
    const chainId = CHAIN_IDS[caip2];
    if (chainId) {
      sessionChains.push(chainId);
    }
  }

  return sessionChains;
}

export function buildSessionAuthenticateProtocolData(
  payload: WalletKitTypes.SessionAuthenticate,
  populatedAuthPayload: AuthTypes.PayloadParams,
  verifyContext?: Verify.Context,
): WalletConnectSessionProposal {
  const { id, topic, params } = payload;

  return {
    id,
    isSessionAuthenticate: true,
    authenticatePayload: populatedAuthPayload,
    verifyContext,
    params: {
      id,
      pairingTopic: topic,
      expiryTimestamp: params.expiryTimestamp,
      relays: [{ protocol: 'irn' }],
      proposer: params.requester,
      // A chain the wallet doesn't know gets no account in the session, so it can't be required
      requiredNamespaces: chainsToRequiredNamespaces(populatedAuthPayload.chains.filter((caip2) => CHAIN_IDS[caip2])),
      optionalNamespaces: {},
    },
  };
}

/**
 * The session chains of the account: those of `chains` that it has. A relay request leaves out an EVM chain of another
 * network than the account's, and gets none when no chain is left. Otherwise the function throws when the account lacks
 * a chain the dApp requires or has none of the chains.
 */
export async function getAccountChains(
  message: DappConnectionRequest<DappProtocolType.WalletConnect>,
  network: ApiNetwork,
  accountId: string,
  chains: ChainId[],
): Promise<StoredSessionChain[]> {
  // A relay session keeps the network a dApp names, while the account signs and sends EVM on its own network only
  const accountChains = message.transport === 'relay' ? filterChainsOnNetwork(chains, network) : chains;
  const { byChain } = await fetchStoredAccount(accountId);

  const missingRequiredChain = accountChains.find((accountChain) => (
    !byChain[accountChain.chain] && isRequiredChain(message, accountChain)
  ));
  if (missingRequiredChain) {
    throw new Error(`${missingRequiredChain.chain} wallet missing in account ${accountId}`);
  }

  const sessionChains = accountChains.flatMap((accountChain) => {
    const wallet = byChain[accountChain.chain];
    if (!wallet) return [];

    return [{
      chain: accountChain.chain,
      network: message.transport === 'extension' ? network : accountChain.network,
      address: wallet.address,
    }];
  });
  // A relay proposal with only EVM chains of another network leaves none to check, and `isRelayProposalOnNetwork`
  // refuses it. An account without any of the chains can't connect. A wallet picker offers only an account with one of
  // the dApp's chains, so after it this means the chains are on the other network.
  if (accountChains.length && !sessionChains.length) {
    throw new ApiBaseError('The dApp requests another network', ApiTransactionError.WrongNetwork);
  }

  return sessionChains;
}

/**
 * The picker checks each wallet against all requested chains, including alternatives the proposed wallet lacks.
 * Only relay EVM chains bind the wallet to a network. The confirmed session gets its own chains and addresses.
 */
export function getRequestedChainsForApproval(
  message: DappConnectionRequest<DappProtocolType.WalletConnect>,
  accountNetwork: ApiNetwork,
  sessionChains: StoredSessionChain[],
): DappConnectionRequestChain[] {
  return message.requestedChains.map((requested) => {
    const { chain } = requested;
    const network = message.transport === 'extension' ? accountNetwork : requested.network;
    const session = sessionChains.find((entry) => entry.chain === chain && entry.network === network);
    const entry: DappConnectionRequestChain = { chain, network, address: session?.address ?? '' };
    if (isRequiredChain(message, entry)) entry.isRequired = true;
    if (message.transport === 'relay' && EVM_CHAIN_NAMES.has(chain)) entry.requiresMatchingNetwork = true;
    return entry;
  });
}

/**
 * Whether the dApp can't connect without the chain. An extension session takes the account's network for each chain,
 * so there the chain alone is compared.
 */
function isRequiredChain(message: DappConnectionRequest<DappProtocolType.WalletConnect>, chainId: ChainId) {
  return namespacesToSessionChains(message.protocolData.params.requiredNamespaces).some((required) => (
    required.chain === chainId.chain && (message.transport === 'extension' || required.network === chainId.network)
  ));
}

/**
 * A relay proposal fits an account when the wallet knows every chain it requires, its required EVM chains are on
 * `network`, and the session gets a chain
 */
export function isRelayProposalOnNetwork(
  message: DappConnectionRequest<DappProtocolType.WalletConnect>,
  sessionChains: ChainId[],
  network: ApiNetwork,
) {
  const requiredCaip2s = getChainsFromRequiredNamespaces(message.protocolData.params.requiredNamespaces);

  return sessionChains.length > 0 && requiredCaip2s.every((caip2) => (
    CHAIN_IDS[caip2] && !isEvmChainOnAnotherNetwork(CHAIN_IDS[caip2], network)
  ));
}

/** A relay proposal fits a new multichain wallet on `network`, which has every chain the app supports */
export function isRelayProposalForNewWallet(
  message: DappConnectionRequest<DappProtocolType.WalletConnect>,
  network: ApiNetwork,
) {
  return isRelayProposalOnNetwork(message, filterChainsOnNetwork(message.requestedChains, network), network);
}

/** A relay proposal names a chain that a wallet on `network` can take: any but an EVM chain of another network */
export function doesRelayProposalNameNetwork(
  message: DappConnectionRequest<DappProtocolType.WalletConnect>,
  network: ApiNetwork,
) {
  return filterChainsOnNetwork(message.requestedChains, network).length > 0;
}

/** Keeps the CAIP-2 ids a relay session can hold: an EVM chain the wallet knows on another network is left out */
export function filterCaip2sOnNetwork(caip2s: string[], network: ApiNetwork) {
  return caip2s.filter((caip2) => !EVM_CHAIN_IDS[caip2] || EVM_CHAIN_IDS[caip2].network === network);
}

function filterChainsOnNetwork(chains: ChainId[], network: ApiNetwork) {
  return chains.filter((chain) => !isEvmChainOnAnotherNetwork(chain, network));
}

function isEvmChainOnAnotherNetwork(chainId: ChainId, network: ApiNetwork) {
  return EVM_CHAIN_NAMES.has(chainId.chain) && chainId.network !== network;
}

/** EIP-5792 `wallet_getCapabilities`: normalize chain id (no leading zero digits after `0x`). */
export function normalizeEip155HexChainId(hex: string): string {
  const value = String(hex ?? '');
  if (!value) throw new TypeError('Invalid chain ID');
  return `0x${BigInt(value).toString(16)}`;
}

export function caip2ToHexChainId(caip2: string): string {
  const match = /^eip155:(\d+)$/.exec(caip2);
  if (!match) {
    throw new Error('Invalid CAIP-2 chain id');
  }
  return `0x${BigInt(match[1]).toString(16)}`;
}

export function hexToEip155Caip2(hex: string): string {
  const value = String(hex ?? '');
  if (!value) throw new TypeError('Invalid chain ID');
  return `eip155:${BigInt(value)}`;
}

function getWalletConnectAuthMethodsForNamespace(namespace: string): string[] {
  if (namespace === 'eip155') {
    return [...WALLET_CONNECT_EVM_AUTH_METHODS];
  }

  if (namespace === 'solana') {
    return [...WALLET_CONNECT_SOLANA_AUTH_METHODS];
  }

  return [];
}

function chainsToRequiredNamespaces(chains: string[]): ProposalTypes.RequiredNamespaces {
  const namespaces: ProposalTypes.RequiredNamespaces = {};

  for (const caip2 of chains) {
    const namespace = caip2.split(':')[0];

    if (!namespaces[namespace]) {
      namespaces[namespace] = {
        chains: [],
        methods: getWalletConnectAuthMethodsForNamespace(namespace),
        events: [],
      };
    }

    const nsChains = namespaces[namespace].chains!;

    if (!nsChains.includes(caip2)) {
      nsChains.push(caip2);
    }
  }

  return namespaces;
}
