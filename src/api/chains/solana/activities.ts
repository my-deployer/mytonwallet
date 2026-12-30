import type {
  ApiActivity,
  ApiFetchActivitySliceOptions,
  ApiNetwork,
  ApiNft,
  ApiSwapActivity,
} from '../../types';
import type { SolanaParsedEvent, SolanaParsedTransaction } from './types';

import { SOLANA } from '../../../config';
import { throwIfAborted } from '../../../util/abortSignal';
import { parseAccountId } from '../../../util/account';
import { mergeSortedActivities, sortActivities } from '../../../util/activities/order';
import { toDecimal } from '../../../util/decimals';
import { classifyFetchFailure, fetchJson } from '../../../util/fetch';
import isEmptyObject from '../../../util/isEmptyObject';
import { logDebug, logDebugError } from '../../../util/logs';
import { getRelayableCexDepositHash } from '../../../util/swap/cexDepositFee';
import { buildTokenId, parseTokenId } from '../../../util/tokenId';
import { getChainByTokenId } from '../../../util/tokens';
import { updateTokensMetadataByAddress } from './util/metadata';
import { getIsNftTransfer, getNftMoves } from './util/nftMoves';
import { parseTxComment } from './util/programParsers';
import { fetchStoredWallet } from '../../common/accounts';
import { updateActivityMetadata } from '../../common/helpers';
import { getTokenById } from '../../common/tokens';
import { SEC } from '../../constants';
import { getEnvironment } from '../../environment';
import { ApiServerError } from '../../errors';
import { NETWORK_CONFIG, SOLANA_PROGRAM_IDS, WSOL_MINT } from './constants';
import { fetchNftsByAddresses } from './nfts';

type TokenChange = {
  amount: bigint;
  decimals: number;
};

type HistoryFilter = {
  fromTimestamp?: number;
  toTimestamp?: number;
  limit?: number;
};

type HistoryRequest = {
  limit: number;
  commitment: string;
  tokenAccounts: string;
  time?: { gte?: number; lte?: number };
  /** Where the previous page ended, in a form both history methods take */
  paginationToken?: string;
};

type HistoryPage = {
  data: SolanaParsedEvent[];
  paginationToken?: string;
};

// Both history methods refuse a request for a larger page
const HISTORY_PAGE_LIMIT = 100;
const UNDECODABLE_HISTORY_STATUS = 500;
const LIGHTHOUSE_PROGRAM_ID = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95';
// Top-level programs of a plain transfer: moving coins, tokens and NFTs, and guarding the transaction
const TRANSFER_PROGRAM_IDS = new Set([
  ...SOLANA_PROGRAM_IDS.system,
  ...SOLANA_PROGRAM_IDS.token,
  ...SOLANA_PROGRAM_IDS.ata,
  ...SOLANA_PROGRAM_IDS.memo,
  ...SOLANA_PROGRAM_IDS.computeBudget,
  ...SOLANA_PROGRAM_IDS.nft,
  LIGHTHOUSE_PROGRAM_ID,
]);

export async function fetchActivitySlice({
  accountId,
  tokenId,
  toTimestamp,
  fromTimestamp,
  limit,
  signal,
}: ApiFetchActivitySliceOptions): Promise<ApiActivity[]> {
  const { network } = parseAccountId(accountId);
  const { address } = await fetchStoredWallet(accountId, 'solana');

  if (tokenId) {
    const { activities } = await getTokenActivitySlice(
      network, address, tokenId, toTimestamp, fromTimestamp, limit, signal,
    );
    return activities;
  } else {
    return getAllActivitySlice(network, address, toTimestamp, fromTimestamp, limit, signal);
  }
}

export async function getTokenActivitySlice(
  network: ApiNetwork,
  address: string,
  tokenId?: string,
  toTimestamp?: number,
  fromTimestamp?: number,
  limit?: number,
  signal?: AbortSignal,
): Promise<{ activities: ApiActivity[]; hasMore: boolean }> {
  const filter = { fromTimestamp, toTimestamp, limit };
  let history: { transactions: SolanaParsedTransaction[]; hasMore: boolean } = { transactions: [], hasMore: false };

  if (!tokenId) {
    history = await fetchSolTxs(network, address, true, filter, signal);
  }

  if (tokenId === SOLANA.tokenId) {
    history = await fetchSolTxs(network, address, false, filter, signal);
  }

  if (tokenId && tokenId !== SOLANA.tokenId) {
    const token = getTokenById(tokenId);

    if (token?.tokenWalletAddress && token.tokenAddress) {
      history = await fetchSolTxs(network, token.tokenWalletAddress, false, filter, signal);
    }
  }

  const { transactions, hasMore } = history;
  const [, nfts] = await Promise.all([
    collectTokensFromTransactions(network, address, transactions, signal),
    collectNftsFromTransactions(network, address, transactions, signal),
  ]);

  const activities = transactions.map((e) => transformSolanaTxToUnified(address, e, nfts));

  return { activities: sortActivities(activities), hasMore };
}

async function getAllActivitySlice(
  network: ApiNetwork,
  address: string,
  toTimestamp?: number,
  fromTimestamp?: number,
  limit?: number,
  signal?: AbortSignal,
) {
  const txsByTokenId: Record<string, ApiActivity[]> = {};

  const { activities: txs } = await getTokenActivitySlice(
    network, address, undefined, toTimestamp, fromTimestamp, limit, signal,
  );

  for (const tx of txs) {
    if (tx.kind === 'transaction') {
      txsByTokenId[tx.tokenId] = [...(txsByTokenId[tx.tokenId] || []), tx];
    } else if (tx.kind === 'swap') {
      txsByTokenId[tx.from] = [...(txsByTokenId[tx.from] || []), tx];
      txsByTokenId[tx.to] = [...(txsByTokenId[tx.to] || []), tx];
    }
  }

  if (isEmptyObject(txsByTokenId)) {
    return [];
  }

  return mergeSortedActivities(...Object.values(txsByTokenId));
}

/**
 * Reads the newest succeeded transactions of an address, page by page when `limit` is over the largest page.
 * A transaction that cannot be read is left out and older ones take its place, as a slice shorter than its limit ends
 * the history.
 */
async function fetchSolTxs(
  network: ApiNetwork,
  address: string,
  withTokens: boolean,
  { fromTimestamp, toTimestamp, limit }: HistoryFilter,
  signal?: AbortSignal,
) {
  const gte = fromTimestamp ? Math.floor((fromTimestamp + SEC) / 1000) : undefined;
  const lte = toTimestamp ? Math.ceil((toTimestamp - SEC) / 1000) : undefined;
  const maxCount = limit ?? HISTORY_PAGE_LIMIT;
  const request: HistoryRequest = {
    limit: Math.min(maxCount, HISTORY_PAGE_LIMIT),
    commitment: 'confirmed',
    tokenAccounts: withTokens ? 'balanceChanged' : 'none',
    time: gte || lte ? { gte, lte } : undefined,
  };

  const transactions: SolanaParsedTransaction[] = [];
  let paginationToken: string | undefined;
  let isPageFull: boolean;

  do {
    const page = await fetchHistoryPage(network, address, { ...request, paginationToken }, signal);
    transactions.push(...await buildParsedTransactions(page.data));
    ({ paginationToken } = page);
    isPageFull = page.data.length >= request.limit;
  } while (isPageFull && paginationToken && transactions.length < maxCount);

  return {
    transactions: transactions.slice(0, maxCount),
    hasMore: limit !== undefined && (transactions.length > maxCount || (isPageFull && Boolean(paginationToken))),
  };
}

/**
 * Reads a page of history. A transaction the API cannot decode fails the whole page, while parsing by signature fails
 * only that transaction, so such a page is read as signatures and parsed by them.
 */
async function fetchHistoryPage(
  network: ApiNetwork,
  address: string,
  request: HistoryRequest,
  signal?: AbortSignal,
): Promise<HistoryPage> {
  try {
    return await fetchJson<HistoryPage>(
      NETWORK_CONFIG[network].getApiUrl('/v1/parsed-events/transaction-history'),
      undefined,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getEnvironment().apiHeaders },
        body: JSON.stringify({ address, ...request }),
        signal,
      },
      { shouldSkipRetryFn: shouldSkipHistoryRetry },
    );
  } catch (err) {
    if (!(err instanceof ApiServerError) || err.statusCode !== UNDECODABLE_HISTORY_STATUS) {
      throw err;
    }

    logDebugError('fetchHistoryPage', 'solana', err);
    const { signatures, paginationToken } = await fetchSignatures(network, address, request, signal);

    return {
      data: signatures.length ? await fetchParsedEvents(network, signatures, signal) : [],
      paginationToken,
    };
  }
}

function shouldSkipHistoryRetry(_message?: string, statusCode?: number) {
  return statusCode === UNDECODABLE_HISTORY_STATUS || classifyFetchFailure(statusCode) === 'terminal';
}

async function fetchSignatures(
  network: ApiNetwork,
  address: string,
  { time, tokenAccounts, ...options }: HistoryRequest,
  signal?: AbortSignal,
) {
  const { result } = await fetchJson<{ result: { data: { signature: string }[]; paginationToken?: string } }>(
    NETWORK_CONFIG[network].rpcUrl,
    undefined,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: '1',
        method: 'getTransactionsForAddress',
        params: [address, {
          ...options,
          transactionDetails: 'signatures',
          sortOrder: 'desc',
          filters: { blockTime: time, status: 'succeeded', tokenAccounts },
        }],
      }),
      signal,
    },
  );

  return { signatures: result.data.map(({ signature }) => signature), paginationToken: result.paginationToken };
}

export async function parseSolTx(
  network: ApiNetwork,
  signature: string,
  signal?: AbortSignal,
): Promise<SolanaParsedTransaction | undefined> {
  const [transaction] = await buildParsedTransactions(await fetchParsedEvents(network, [signature], signal));

  return transaction;
}

function fetchParsedEvents(network: ApiNetwork, signatures: string[], signal?: AbortSignal) {
  return fetchJson<SolanaParsedEvent[]>(
    NETWORK_CONFIG[network].getApiUrl('/v1/parsed-events/transactions'),
    undefined,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getEnvironment().apiHeaders },
      body: JSON.stringify({ transactions: signatures }),
      signal,
    },
  );
}

function buildParsedTransactions(events: SolanaParsedEvent[]): Promise<SolanaParsedTransaction[]> {
  return Promise.all(events
    .filter(({ parserStatus }) => parserStatus === 'OK')
    .map(async ({ signature, parsed }) => {
      const transaction = { ...parsed!, signature };
      return { ...transaction, nftMoves: await getNftMoves(transaction) };
    }));
}

export async function collectTokensFromTransactions(
  network: ApiNetwork,
  address: string,
  rawTxs: SolanaParsedTransaction[],
  signal?: AbortSignal,
) {
  const addresses = new Set<string>();

  for (const tx of rawTxs) {
    for (const transfer of tx.tokenTransfers) {
      if ([transfer.fromUserAccount, transfer.toUserAccount].includes(address)) {
        addresses.add(transfer.mint);
      }
    }
  }

  await updateTokensMetadataByAddress(network, [...addresses], signal);
}

export async function collectNftsFromTransactions(
  network: ApiNetwork,
  address: string,
  rawTxs: SolanaParsedTransaction[],
  signal?: AbortSignal,
) {
  const addresses = new Set<string>();

  for (const tx of rawTxs) {
    for (const move of tx.nftMoves) {
      if ([move.fromAddress, move.toAddress].includes(address)) {
        addresses.add(move.address);
      }
    }
  }

  if (addresses.size) {
    const nfts = await fetchNftsByAddresses(network, [...addresses], signal);
    throwIfAborted(signal);
    return nfts;
  }
  return [];
}

export function transformSolanaTxToUnified(
  address: string,
  tx: SolanaParsedTransaction,
  nfts: ApiNft[],
): ApiActivity {
  const comment = parseTxComment(tx);

  if (tx.summary?.type === 'swap') {
    const swap = transformSwap(address, tx, comment) ?? transformTokenExchange(address, tx, comment);
    if (swap) {
      return swap;
    }
  }

  const nftActivity = transformNftMove(address, tx, nfts, comment);
  if (nftActivity) {
    return nftActivity;
  }

  const isPlainTransfer = tx.instructions.every(({ innerInstructionIndex, programId }) => {
    // eslint-disable-next-line no-null/no-null
    return innerInstructionIndex !== null || TRANSFER_PROGRAM_IDS.has(programId);
  });
  const activity = isPlainTransfer
    ? transformTransfer(address, tx, comment)
    : transformTokenExchange(address, tx, comment)
      ?? (tx.summary?.type === 'transfer' ? transformTransfer(address, tx, comment) : undefined);

  return activity ?? transformContractCall(address, tx, comment);
}

function transformSwap(address: string, tx: SolanaParsedTransaction, comment: string | undefined) {
  const {
    input_mint: inputMint, output_mint: outputMint, in_amount: inAmount, actual_out_amount: outAmount,
  } = tx.summary?.parsedData ?? {};
  if (!inputMint || !outputMint || !inAmount || !outAmount || !getHasSentSwapInput(address, tx, inputMint, inAmount)) {
    return undefined;
  }

  const inputDecimals = getMintDecimals(tx, inputMint);
  const outputDecimals = getMintDecimals(tx, outputMint);
  if (inputDecimals === undefined || outputDecimals === undefined) {
    return undefined;
  }

  // The amounts of the swap leave out the fees of the platforms that route it, so the wallet's own transfers decide
  // them. These are summed, not netted, as a later step of the transaction may spend what the swap paid out. Native
  // coins a pool takes or pays out without wrapping them show in no token transfer.
  const sent = sumTokenTransfers(address, tx, inputMint, 'fromUserAccount');
  const received = sumTokenTransfers(address, tx, outputMint, 'toUserAccount');

  return buildSwap(address, tx, comment, {
    from: getSwapTokenId(inputMint),
    fromAmount: toDecimal(sent > 0n ? sent : BigInt(inAmount), inputDecimals),
    to: getSwapTokenId(outputMint),
    toAmount: toDecimal(received > 0n ? received : BigInt(outAmount), outputDecimals),
  });
}

/** Whether the wallet sent the input of a swap, rather than only paying for or relaying the swap of another account */
function getHasSentSwapInput(address: string, tx: SolanaParsedTransaction, mint: string, amount: string) {
  if (sumTokenTransfers(address, tx, mint, 'fromUserAccount') >= BigInt(amount)) {
    return true;
  }

  // A pool may take native coins without their being wrapped
  return mint === WSOL_MINT && tx.nativeTransfers
    .reduce((sum, e) => sum + (e.fromUserAccount === address ? BigInt(e.amount) : 0n), 0n) >= BigInt(amount);
}

/** A swap from what the wallet sent and received in tokens, when exactly that can be told apart */
function transformTokenExchange(address: string, tx: SolanaParsedTransaction, comment: string | undefined) {
  const changes = [...getTokenChanges(address, tx)];
  const sent = changes.find(([, { amount }]) => amount < 0n);
  const received = changes.find(([, { amount }]) => amount > 0n);
  if (!sent || !received) {
    return undefined;
  }

  return buildSwap(address, tx, comment, {
    from: getSwapTokenId(sent[0]),
    fromAmount: toDecimal(-sent[1].amount, sent[1].decimals),
    to: getSwapTokenId(received[0]),
    toAmount: toDecimal(received[1].amount, received[1].decimals),
  });
}

function sumTokenTransfers(
  address: string,
  tx: SolanaParsedTransaction,
  mint: string,
  side: 'fromUserAccount' | 'toUserAccount',
) {
  return tx.tokenTransfers
    .filter((e) => e.mint === mint && e[side] === address)
    .reduce((sum, e) => sum + BigInt(e.rawTokenAmount), 0n);
}

/** The net change of each token of the wallet, by mint */
function getTokenChanges(address: string, tx: SolanaParsedTransaction) {
  const changes = new Map<string, TokenChange>();

  for (const { mint, rawTokenAmount, decimals, fromUserAccount, toUserAccount } of tx.tokenTransfers) {
    const sign = (toUserAccount === address ? 1n : 0n) - (fromUserAccount === address ? 1n : 0n);
    if (sign) {
      changes.set(mint, { amount: (changes.get(mint)?.amount ?? 0n) + sign * BigInt(rawTokenAmount), decimals });
    }
  }

  return changes;
}

function buildSwap(
  address: string,
  tx: SolanaParsedTransaction,
  comment: string | undefined,
  assets: Pick<ApiSwapActivity, 'from' | 'fromAmount' | 'to' | 'toAmount'>,
) {
  return updateActivityMetadata({
    id: tx.signature,
    kind: 'swap',
    comment,
    fromAddress: address,
    timestamp: tx.blockTime * 1000,
    ...assets,
    networkFee: toDecimal(BigInt(tx.fee), SOLANA.decimals),
    swapFee: '0',
    status: getStatus(tx),
    hashes: [],
    transactionIds: {},
    externalMsgHashNorm: tx.signature,
  });
}

function transformNftMove(address: string, tx: SolanaParsedTransaction, nfts: ApiNft[], comment: string | undefined) {
  const move = tx.nftMoves.find(({ fromAddress, toAddress }) => fromAddress === address || toAddress === address);
  if (!move) {
    return undefined;
  }

  const { fromAddress = '', toAddress = '' } = move;
  const nft = nfts.find((e) => e.address === move.address);
  const isTrade = Boolean(fromAddress && toAddress) && fromAddress !== toAddress
    && getHasNftPayment(address, tx, toAddress === address);

  return buildTransaction(address, tx, comment, {
    fromAddress,
    toAddress,
    amount: 0n,
    tokenId: SOLANA.tokenId,
    // A trade is incoming when the wallet is paid for the NFT
    isIncoming: isTrade ? toAddress !== address : toAddress === address,
    nft,
    type: isTrade ? 'nftTrade' : toAddress ? undefined : 'burn',
  });
}

/** Whether the wallet paid for the NFT it received, or was paid for the NFT it sent */
function getHasNftPayment(address: string, tx: SolanaParsedTransaction, isBuyer: boolean) {
  const lamports = tx.nativeTransfers.reduce((sum, { fromUserAccount, toUserAccount, amount }) => {
    const sign = (toUserAccount === address ? 1n : 0n) - (fromUserAccount === address ? 1n : 0n);
    return sum + sign * BigInt(amount);
  }, 0n);
  const hasTokenPayment = tx.tokenTransfers.some((transfer) => {
    return !getIsNftTransfer(transfer) && (isBuyer ? transfer.fromUserAccount : transfer.toUserAccount) === address;
  });

  return hasTokenPayment || (isBuyer ? lamports < 0n : lamports > 0n);
}

function transformTransfer(address: string, tx: SolanaParsedTransaction, comment: string | undefined) {
  if (!tx.tokenTransfers.length) {
    const transfer = tx.nativeTransfers.find((e) => e.toUserAccount === address)
      ?? tx.nativeTransfers.find((e) => e.fromUserAccount === address);

    return transfer && buildTransaction(address, tx, comment, {
      fromAddress: transfer.fromUserAccount,
      toAddress: transfer.toUserAccount,
      amount: BigInt(transfer.amount),
      tokenId: SOLANA.tokenId,
    });
  }

  const transfer = tx.tokenTransfers.find((e) => e.toUserAccount === address)
    ?? tx.tokenTransfers.find((e) => e.fromUserAccount === address);

  return transfer && buildTransaction(address, tx, comment, {
    fromAddress: transfer.fromUserAccount ?? '',
    toAddress: transfer.toUserAccount ?? '',
    amount: BigInt(transfer.rawTokenAmount),
    tokenId: buildTokenId('solana', transfer.mint),
    type: transfer.toUserAccount || transfer.toTokenAccount ? undefined : 'burn',
  });
}

function transformContractCall(address: string, tx: SolanaParsedTransaction, comment: string | undefined) {
  const fromAddress = tx.feePayer;
  // eslint-disable-next-line no-null/no-null
  const topLevelInstructions = tx.instructions.filter(({ innerInstructionIndex }) => innerInstructionIndex === null);
  // A transaction may have no instructions and only pay its fee
  const lastProgramId = topLevelInstructions.at(-1)?.programId ?? address;

  logDebug('Unknown transaction type', tx.signature);

  return buildTransaction(address, tx, comment, {
    fromAddress,
    toAddress: fromAddress !== address ? address : lastProgramId,
    amount: 0n,
    tokenId: SOLANA.tokenId,
    isIncoming: fromAddress !== address,
    type: 'callContract',
  });
}

/** Builds a transaction row; the amount is signed by `isIncoming`, which defaults to the wallet being the receiver */
function buildTransaction(
  address: string,
  tx: SolanaParsedTransaction,
  comment: string | undefined,
  {
    fromAddress, toAddress, amount, tokenId, isIncoming = toAddress === address, nft, type,
  }: {
    fromAddress: string;
    toAddress: string;
    amount: bigint;
    tokenId: string;
    isIncoming?: boolean;
    nft?: ApiNft;
    type?: 'burn' | 'nftTrade' | 'callContract';
  },
) {
  return updateActivityMetadata({
    id: tx.signature,
    kind: 'transaction',
    timestamp: tx.blockTime * 1000,
    comment,
    fromAddress,
    toAddress,
    amount: isIncoming ? amount : -amount,
    tokenId,
    isIncoming,
    normalizedAddress: address,
    fee: BigInt(tx.fee),
    nft,
    type,
    shouldHide: false,
    status: getStatus(tx),
    externalMsgHashNorm: tx.signature,
  });
}

function getStatus(tx: SolanaParsedTransaction): 'completed' | 'failed' {
  return tx.transactionStatus === 'ERROR' ? 'failed' : 'completed';
}

function getSwapTokenId(mint: string) {
  return mint === WSOL_MINT ? SOLANA.tokenId : buildTokenId('solana', mint);
}

function getMintDecimals(tx: SolanaParsedTransaction, mint: string) {
  return mint === WSOL_MINT
    ? SOLANA.decimals
    : tx.tokenTransfers.find((e) => e.mint === mint)?.decimals ?? getTokenById(buildTokenId('solana', mint))?.decimals;
}

export async function fetchActivityDetails(
  accountId: string,
  activity: ApiActivity,
  signal?: AbortSignal,
): Promise<ApiActivity | undefined> {
  // Only a swap row sent from Solana waits for the fee of its transaction
  if (!activity.shouldLoadDetails || activity.kind !== 'swap' || getChainByTokenId(activity.from) !== 'solana') {
    return undefined;
  }

  const signature = activity.cex ? getRelayableCexDepositHash(activity) : activity.externalMsgHashNorm;
  if (!signature) {
    return undefined;
  }

  const { network } = parseAccountId(accountId);
  // The backend fee of a CEX row may be in the wrong currency, so without the transaction the row keeps waiting
  const unread = activity.cex ? activity : undefined;
  let tx: SolanaParsedTransaction | undefined;
  try {
    tx = await parseSolTx(network, signature, signal);
  } catch (err) {
    throwIfAborted(signal);
    // A failed request leaves a DEX swap row with the fee the backend reported
    logDebugError('fetchActivityDetails', 'solana', err);
    return unread;
  }
  throwIfAborted(signal);
  if (!tx) {
    return unread;
  }

  if (activity.cex) {
    const { address } = await fetchStoredWallet(accountId, 'solana');
    throwIfAborted(signal);
    const relayerFee = getRelayerTokenFee(tx, address, activity);

    return {
      ...activity,
      ...(relayerFee !== undefined && { networkFee: relayerFee }),
      extra: { ...activity.extra, isGasless: relayerFee !== undefined },
      shouldLoadDetails: undefined,
    };
  }

  return {
    ...activity,
    networkFee: toDecimal(BigInt(tx.fee), SOLANA.decimals),
    shouldLoadDetails: undefined,
  };
}

/**
 * A relayer pays the network fee of a gasless deposit and takes the sold token for it in the same transaction,
 * into an account that is not the fee payer's. So the fee is what left the wallet besides the deposit itself.
 */
function getRelayerTokenFee(tx: SolanaParsedTransaction, address: string, swap: ApiSwapActivity) {
  if (tx.feePayer === address) {
    return undefined;
  }

  const mint = parseTokenId(swap.from)?.address;
  const payinAddress = swap.cex?.payinAddress;
  const transfers = tx.tokenTransfers
    .filter((transfer) => transfer.fromUserAccount === address && transfer.mint === mint)
    .filter(({ toUserAccount, toTokenAccount }) => toUserAccount !== payinAddress && toTokenAccount !== payinAddress);
  const fee = transfers.reduce((sum, { rawTokenAmount }) => sum + BigInt(rawTokenAmount), 0n);

  return fee > 0n ? toDecimal(fee, transfers[0].decimals) : undefined;
}
