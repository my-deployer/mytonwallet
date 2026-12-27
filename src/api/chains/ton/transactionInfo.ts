import { WalletContractV5R1 } from '@ton/ton/dist/wallets/WalletContractV5R1';

import type {
  ApiActivity, ApiFetchTransactionByIdOptions, ApiNetwork, ApiNftSuperCollection, ApiSwapActivity,
} from '../../types';
import type { AddressBook, AnyAction, JettonWalletMetadata, MetadataMap, Trace } from './toncenter/types';

import { omit } from '../../../util/iteratees';
import { logDebugError } from '../../../util/logs';
import { toBase64Address } from './util/tonCore';
import { OpCode as MfaOpCode } from './contracts/MfaExtension';
import { getNftSuperCollectionsByCollectionAddress } from '../../common/addresses';
import { base64ToBytes, bytesToBase64, hexToBytes } from '../../common/utils';
import { parseActionsToActivities } from './toncenter/actions';
import { extractMetadata } from './toncenter/metadata';
import { fetchTraceByIdOrHash, fetchTraceByTxHash } from './toncenter/traces';
import { fillActivityDetails } from './activities';
import { parseTrace } from './traces';

type ParseContext = {
  network: ApiNetwork;
  addressBook: AddressBook;
  metadata: MetadataMap;
  nftSuperCollectionsByCollectionAddress: Record<string, ApiNftSuperCollection>;
};

const HEX_HASH_REGEX = /^(?:0x)?([\da-f]{64})$/i;
/** `wallet_v5r1`, `tg_wallet` and `multisig_v2`, but not `jetton_wallet`, which is a contract behind a wallet */
const WALLET_INTERFACE_REGEX = /^(?!jetton_).*(wallet|multisig)/;

/**
 * Fetches transaction/trace info by hash or trace ID for deeplink viewing.
 * `walletAddress` is the wallet the caller views the transaction from: `isIncoming` is relative to it, and all
 * activities of the trace are returned. The caller passes an empty `walletAddress` when it does not know whose
 * transaction it is (a shared link). Then `parseActivitiesByHash` finds the wallet, and only its activities are
 * returned, the same ones its history shows.
 * For TON, `txId` can be a trace id, the hash of any transaction of the trace or a message hash.
 */
export async function fetchTransactionById(
  { network, walletAddress, ...options }: ApiFetchTransactionByIdOptions,
): Promise<ApiActivity[]> {
  const isTxId = 'txId' in options;

  try {
    const { trace, addressBook, metadata } = isTxId
      ? await fetchTraceByIdOrHash({ network, txId: options.txId })
      : await fetchTraceByTxHash({ network, txHash: options.txHash });

    if (!trace || !trace.actions?.length) {
      return [];
    }

    const nftSuperCollectionsByCollectionAddress = await getNftSuperCollectionsByCollectionAddress();
    const context: ParseContext = { network, addressBook, metadata, nftSuperCollectionsByCollectionAddress };

    const activities = walletAddress
      ? parseActionsToActivities(trace.actions, { ...context, walletAddress })
      : parseActivitiesByHash(trace, isTxId ? options.txId : options.txHash, context);

    /*
      Populate fee details for activities that require them.
      We need to parse the trace using the activity's initiator address, not the viewer's wallet,
      because `parseTrace` filters actions by the wallet address - therefore, actions with other initiators will be missing.
      Also, we omit the `ourFee` field to avoid duplication (`ourFee` will be presented as its own activity).
    */
    return activities.map((activity) => {
      if (!activity.shouldLoadDetails || activity.kind === 'perps') {
        return activity;
      }

      try {
        let initiatorAddress = activity.fromAddress;

        if (initiatorAddress.startsWith('0:')) {
          const userFriendly = addressBook[initiatorAddress]?.user_friendly;

          if (userFriendly) {
            initiatorAddress = userFriendly;
          }
        }

        const parsedTrace = parseTrace({
          network,
          walletAddress: initiatorAddress,
          actions: trace.actions,
          traceDetail: trace.trace,
          addressBook,
          metadata,
          transactions: trace.transactions,
          nftSuperCollectionsByCollectionAddress,
        });

        const filledActivity = fillActivityDetails(activity, parsedTrace);

        return omit(filledActivity as ApiSwapActivity, ['ourFee']);
      } catch (err) {
        logDebugError('fetchTransactionById.fillActivityDetails', activity.id, err);

        return activity;
      }
    });
  } catch (err) {
    logDebugError('fetchTransactionById', 'ton', err);
    return [];
  }
}

/**
 * The root transaction and the messages lead to the wallet that signed the transaction. Any other transaction of the
 * trace belongs to one account, so its hash, such as the hash of a payout, leads to the transfer of that account. A
 * contract, such as a DEX router, is nobody's wallet, so its transactions lead to the signer too.
 */
function parseActivitiesByHash(trace: Trace, hash: string, context: ParseContext) {
  const { network, addressBook, metadata } = context;

  const txHash = toBase64Hash(hash);
  const transaction = txHash !== trace.trace.tx_hash ? trace.transactions[txHash] : undefined;

  if (transaction) {
    const { account } = transaction;
    const actions = trace.actions.filter(({ transactions }) => transactions.includes(txHash));
    const owner = getJettonWalletOwner(account, actions, metadata) ?? account;
    const ownerAddress = toUserFriendlyAddress(owner, addressBook, network);
    const ownerActivities = getIsKnownContract(owner, addressBook)
      ? []
      : parseWalletActivities(actions, ownerAddress, context)
        .filter((activity) => getIsActivityParty(activity, ownerAddress, addressBook));

    if (ownerActivities.length) return ownerActivities;
  }

  const signerAddress = getSignerAddress(trace, addressBook, network);

  return parseWalletActivities(trace.actions, signerAddress, context)
    .filter((activity) => (
      activity.kind !== 'transaction' || activity.isIncoming || getIsActivityParty(activity, signerAddress, addressBook)
    ));
}

/** Toncenter finds a transaction by a hash in hex and in both base64 alphabets, and returns the hash in plain base64 */
function toBase64Hash(hash: string) {
  const hex = HEX_HASH_REGEX.exec(hash)?.[1];

  return bytesToBase64(hex ? hexToBytes(hex) : base64ToBytes(hash));
}

/** Tokens move through jetton wallets, whose transactions belong to the wallets behind them */
function getJettonWalletOwner(account: string, actions: AnyAction[], metadata: MetadataMap) {
  const jettonWallet = extractMetadata<JettonWalletMetadata>(account, metadata, 'jetton_wallets');
  if (jettonWallet?.extra?.owner) return jettonWallet.extra.owner;

  // Toncenter may not have indexed a new jetton wallet yet, but the action can name the owner
  for (const action of actions) {
    if (action.type === 'jetton_transfer') {
      if (action.details.sender_jetton_wallet === account) return action.details.sender;
      if (action.details.receiver_jetton_wallet === account) return action.details.receiver;
    } else if (action.type === 'jetton_mint') {
      if (action.details.receiver_jetton_wallet === account) return action.details.receiver;
    } else if (action.type === 'jetton_burn') {
      if (action.details.owner_jetton_wallet === account) return action.details.owner;
    }
  }

  return undefined;
}

/**
 * A sale can pay a wallet that is no side of the NFT transfer, such as the recipient of the royalty. Such a wallet
 * takes the place of the previous owner here, for the caller to find it in the activity.
 */
function parseWalletActivities(actions: AnyAction[], walletAddress: string, context: ParseContext): ApiActivity[] {
  return actions.flatMap((action) => {
    const activities = parseActionsToActivities([action], { ...context, walletAddress });
    const isNftAction = action.type === 'nft_purchase' || action.type === 'nft_transfer';
    // Without the payout address the parser takes any wallet for the paid one
    if (!isNftAction || !action.details.payout_address) return activities;

    return activities.map((activity) => (
      activity.kind === 'transaction' && activity.type === 'nftTrade' && activity.isIncoming
        ? { ...activity, fromAddress: walletAddress }
        : activity
    ));
  });
}

function getIsActivityParty(activity: ApiActivity, address: string, addressBook: AddressBook) {
  if (activity.kind === 'perps') return false;
  // Unlike a transfer, a swap keeps the raw address
  if (activity.kind === 'swap') return addressBook[activity.fromAddress]?.user_friendly === address;

  return activity.fromAddress === address || activity.toAddress === address;
}

/** Toncenter does not recognize some accounts, such as a wallet that is not deployed yet, so they are not contracts */
function getIsKnownContract(rawAddress: string, addressBook: AddressBook) {
  const interfaces = addressBook[rawAddress]?.interfaces;

  return Boolean(interfaces?.length && !interfaces.some((name) => WALLET_INTERFACE_REGEX.test(name)));
}

/**
 * The account that received the external message signed the transaction, unless the message came through the MFA
 * extension or a gasless relayer: then the wallet is the one they make act.
 */
function getSignerAddress(trace: Trace, addressBook: AddressBook, network: ApiNetwork) {
  const rootTransaction = trace.transactions[trace.trace.tx_hash];
  if (!rootTransaction) return '';

  const { account, in_msg: inMessage, out_msgs: outMessages } = rootTransaction;
  const isMfaExtensionMessage = (Number(inMessage.opcode) as MfaOpCode) === MfaOpCode.SEND_ACTIONS;
  const walletOpCode = isMfaExtensionMessage
    ? WalletContractV5R1.OpCodes.auth_extension
    : WalletContractV5R1.OpCodes.auth_signed_internal;
  const walletMessage = outMessages.find(({ opcode }) => Number(opcode) === walletOpCode);
  const rawAddress = walletMessage?.destination ?? account;

  return toUserFriendlyAddress(rawAddress, addressBook, network);
}

function toUserFriendlyAddress(rawAddress: string, addressBook: AddressBook, network: ApiNetwork) {
  return addressBook[rawAddress]?.user_friendly ?? toBase64Address(rawAddress, false, network);
}
