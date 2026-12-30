import type {
  Address,
  Base58EncodedBytes,
  Instruction,
  Signature,
  Transaction,
  TransactionPartialSigner,
  TransactionSigner,
} from '@solana/kit';
import {
  appendTransactionMessageInstructions,
  bytesEqual,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  decompileTransactionMessage,
  getBase58Decoder,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';

import type { ExplainedTransferFee } from '../../../util/fee/transferFee';
import type {
  ApiAnyDisplayError,
  ApiFetchEstimateDieselResult,
  ApiNetwork,
  ApiNft,
  ApiProviderPaymentProof,
  ApiSubmitGasfullTransferOptions,
  ApiSubmitGasfullTransferResult,
  ApiSubmitGaslessTransferOptions,
  ApiSubmitGaslessTransferResult,
  ApiTransferPayload,
} from '../../types';
import {
  type ApiCheckTransactionDraftOptions,
  type ApiCheckTransactionDraftResult,
  ApiCommonError,
  ApiTransactionDraftError,
  ApiTransactionError,
} from '../../types';

import { SOLANA_GASLESS_PAYER_ADDRESS } from '../../../config';
import { getCanopyDepthFromAccountData } from '../../../lib/solana-program/accountCompression';
import { getAddMemoInstruction } from '../../../lib/solana-program/memo';
import {
  burnCNFT,
  burnLegacyNft,
  burnMPLCoreNft,
  getMplCoreTransferInstruction,
  getPnftTransferInstruction,
  transferCNFT,
} from '../../../lib/solana-program/metaplex';
import { getTransferSolInstruction } from '../../../lib/solana-program/system';
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstructionAsync,
  getTransferInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from '../../../lib/solana-program/token';
import {
  findAssociatedToken2022Pda,
  getCreateAssociatedToken2022IdempotentInstructionAsync,
  getTransferCheckedInstruction,
  getTransferInstructionDataDecoder,
  TRANSFER_DISCRIMINATOR,
} from '../../../lib/solana-program/token2022';
import { throwIfAborted } from '../../../util/abortSignal';
import { parseAccountId } from '../../../util/account';
import { bigintMax } from '../../../util/bigint';
import { explainApiTransferFee, getDieselTokenAmount, isDieselAvailable } from '../../../util/fee/transferFee';
import { logDebugError } from '../../../util/logs';
import { buildTokenId } from '../../../util/tokenId';
import { getNativeToken } from '../../../util/tokens';
import { getSolanaClient, type SolanaClient } from './util/client';
import { fetchStoredChainAccount, fetchStoredWallet } from '../../common/accounts';
import { callBackendPost } from '../../common/backend';
import { DIESEL_NOT_AVAILABLE } from '../../common/other';
import { broadcastProviderPayment } from '../../common/providerPayment';
import { getTokenByAddress, getTokenById } from '../../common/tokens';
import { handleServerError } from '../../errors';
import { isValidAddress } from './address';
import { fetchPrivateKeyString, getSignerFromPrivateKey } from './auth';
import { ATA_RENT_LAMPORTS, DEFAULT_FEE, SOLANA_PROGRAM_IDS } from './constants';
import { emulateTransaction } from './emulation';
import { signWithLedger } from './hardware';
import { getAssetProof } from './nfts';
import { signTransfer } from './sign';
import { getTokenBalance, getWalletBalance } from './wallet';

export const FALLBACK_FEE = 5000000n;

const TOKEN_ACCOUNT_SIZE = 165n;
const MAX_BALANCE_WITH_CHECK_DIESEL = 3_000_000n; // 0.003 SOL

async function checkTransactionDraftWithGasless({
  draft,
  fee,
  realFee,
  network,
  accountId,
  address,
  tokenAddress,
  payload,
  amount,
  toAddress,
  allowGasless,
  nativeBalance,
  signal,
}: {
  draft: ApiCheckTransactionDraftResult;
  fee: bigint;
  realFee: bigint;
  network: ApiNetwork;
  accountId: string;
  address: string;
  tokenAddress: string;
  payload?: ApiTransferPayload;
  amount: bigint;
  toAddress: string;
  allowGasless?: boolean;
  nativeBalance: bigint;
  signal?: AbortSignal;
}) {
  let isEnoughBalanceForGasless: boolean | undefined;
  const client = getSolanaClient(network);

  const tokenBalance = await getTokenBalance(network, address, tokenAddress, signal);

  draft.diesel = DIESEL_NOT_AVAILABLE;

  // Rebuild the same transaction with gasless flag
  const serializedB64Transaction = await buildTransaction(client, network, {
    type: 'simulation',
    amount: amount ?? 0n,
    tokenAddress,
    source: address,
    destination: toAddress,
    payload,
    isGasless: true,
  }, signal);

  if (allowGasless) {
    draft.diesel = await getDiesel({
      transaction: serializedB64Transaction,
      accountId,
      tokenAddress,
      nativeBalance,
      tokenBalance,
      signal,
    });
  }

  const canTransferGasfully = nativeBalance >= fee;

  if (isDieselAvailable(draft.diesel)) {
    const dieselFee = getDieselTokenAmount(draft.diesel);

    isEnoughBalanceForGasless = tokenBalance >= dieselFee;

    if (isEnoughBalanceForGasless && (amount ?? 0n) + dieselFee > tokenBalance) {
      draft.error = ApiTransactionDraftError.InsufficientBalance;
    }
  } else {
    isEnoughBalanceForGasless = canTransferGasfully && (amount ?? 0n) <= tokenBalance;
  }

  const gaslessExplainedFee: ExplainedTransferFee = {
    isGasless: true,
    canTransferFullBalance: false,
    realFee: {
      precision: 'exact',
      terms: {
        token: draft.diesel.realFee,
        native: 0n,
      },
      nativeSum: 0n,
    },
    fullFee: {
      precision: 'exact',
      terms: {
        token: draft.diesel.realFee,
        native: 0n,
      },
      nativeSum: 0n,
    },
  };

  draft.explainedFee = isEnoughBalanceForGasless && isDieselAvailable(draft.diesel)
    ? gaslessExplainedFee
    : explainApiTransferFee({
      fee,
      realFee,
      diesel: draft.diesel,
      tokenId: getNativeToken('solana').tokenId,
    });

  return {
    draft,
    isEnoughBalanceForGasless,
  };
}

export async function checkTransactionDraft(
  options: ApiCheckTransactionDraftOptions,
  signal?: AbortSignal,
): Promise<ApiCheckTransactionDraftResult> {
  const {
    accountId, amount, toAddress, tokenAddress, payload, allowGasless, isGaslessPreferred,
  } = options;
  const { network } = parseAccountId(accountId);

  if (payload?.type === 'comment' && payload.shouldEncrypt) {
    throw new Error('Encrypted comments are not supported in Solana');
  }

  const client = getSolanaClient(network);
  const result: ApiCheckTransactionDraftResult = {};

  try {
    if (!isValidAddress(toAddress)) {
      return { error: ApiTransactionDraftError.InvalidToAddress };
    }

    // Tokens go to an account derived from the recipient's wallet; one derived from a token account is unspendable
    if (tokenAddress && await getIsTokenAccount(network, toAddress, signal)) {
      return { error: ApiTransactionDraftError.InvalidToAddress };
    }

    result.resolvedAddress = toAddress;

    const { address } = await fetchStoredWallet(accountId, 'solana');
    const walletBalance = await getWalletBalance(network, address, signal);
    // A developer who prefers gasless has the diesel priced as if the wallet held no SOL
    const dieselNativeBalance = isGaslessPreferred ? 0n : walletBalance;

    const serializedB64Transaction = await buildTransaction(client, network, {
      type: 'simulation',
      amount: amount ?? 0n,
      tokenAddress,
      source: address,
      destination: toAddress,
      payload,
    }, signal);

    const estimationResult = await estimateTransactionFee({
      network,
      serializedB64Transaction,
      nativeAmount: tokenAddress ? 0n : amount,
      signal,
    });

    if ('error' in estimationResult) {
      if (estimationResult.error === ApiTransactionDraftError.InsufficientBalance) {
        if (tokenAddress) {
          const { draft, isEnoughBalanceForGasless } = await checkTransactionDraftWithGasless({
            draft: result,
            fee: FALLBACK_FEE,
            realFee: FALLBACK_FEE,
            network,
            accountId,
            address,
            tokenAddress,
            payload,
            amount: amount ?? 0n,
            toAddress,
            allowGasless,
            nativeBalance: dieselNativeBalance,
            signal,
          });

          if (isEnoughBalanceForGasless) {
            return draft;
          }
        }
      }

      const fallbackResult: ApiCheckTransactionDraftResult = {
        ...result,
        explainedFee: explainApiTransferFee({
          fee: FALLBACK_FEE,
          realFee: FALLBACK_FEE,
          diesel: DIESEL_NOT_AVAILABLE,
          tokenId: getNativeToken('solana').tokenId,
        }),
      };

      return { ...fallbackResult, error: estimationResult.error };
    }

    const fee = estimationResult.fee;
    result.diesel = DIESEL_NOT_AVAILABLE;

    let isEnoughBalance: boolean;

    if (!tokenAddress) {
      isEnoughBalance = walletBalance >= fee + (amount ?? 0n);
    } else {
      isEnoughBalance = walletBalance >= fee;

      if (!isEnoughBalance || isGaslessPreferred) {
        const { draft, isEnoughBalanceForGasless } = await checkTransactionDraftWithGasless({
          draft: result,
          fee,
          realFee: fee,
          network,
          accountId,
          address,
          tokenAddress,
          payload,
          amount: amount ?? 0n,
          toAddress,
          nativeBalance: dieselNativeBalance,
          allowGasless,
          signal,
        });

        if (isEnoughBalanceForGasless) {
          return draft;
        }
      }
    }

    if (!isEnoughBalance) {
      result.error = ApiTransactionDraftError.InsufficientBalance;
    }

    const feeForExplained = fee ?? FALLBACK_FEE;
    const tokenId = tokenAddress
      ? getTokenByAddress(tokenAddress, 'solana')!.tokenId
      : getNativeToken('solana').tokenId;

    result.explainedFee = explainApiTransferFee({
      fee: feeForExplained,
      realFee: feeForExplained,
      diesel: result.diesel,
      tokenId,
    });

    return result;
  } catch (err) {
    if (signal) throw err;
    logDebugError('solana:checkTransactionDraft', err);
    return {
      ...handleServerError(err),
      ...result,
    };
  }
}

export async function submitGasfullTransfer(
  options: ApiSubmitGasfullTransferOptions,
): Promise<ApiSubmitGasfullTransferResult | { error: string }> {
  const {
    accountId, enclaveToken = '', toAddress, amount, fee = 0n, tokenAddress, payload, noFeeCheck, maxFee,
  } = options;
  const { network } = parseAccountId(accountId);

  if (payload?.type === 'comment' && payload.shouldEncrypt) {
    throw new Error('Encrypted comments are not supported in Solana');
  }

  try {
    const client = getSolanaClient(network);

    const account = await fetchStoredChainAccount(accountId, 'solana');
    if (account.type === 'view') throw new Error('Not supported by View accounts');

    const { address } = account.byChain.solana;

    if (!noFeeCheck) {
      const walletBalance = await getWalletBalance(network, address);
      const totalTxAmount = tokenAddress ? fee : fee + amount;
      const isEnoughBalanceWithFee = walletBalance >= totalTxAmount;

      if (!isEnoughBalanceWithFee) {
        return { error: ApiTransactionError.InsufficientBalance };
      }
    }

    // A fee cap that does not cover opening the recipient's token account was quoted while that account existed. Should
    // the recipient close it since, the transfer fails rather than pays the rent to open it again.
    let shouldCreateRecipientAccount = true;
    if (tokenAddress && maxFee !== undefined) {
      const accountCost = await fetchTokenAccountCost(client, tokenAddress, toAddress);
      if (accountCost === undefined) return { error: ApiTransactionError.FeeTooHigh };
      shouldCreateRecipientAccount = maxFee >= accountCost + DEFAULT_FEE;
    }

    let proof: ApiProviderPaymentProof | undefined;
    const buildSignedTransaction = (signer: TransactionPartialSigner) => buildTransaction(client, network, {
      type: 'real',
      onSigned: options.providerPayment ? (txId, height) => {
        proof = { txId, lastValidBlockHeight: height.toString() };
      } : undefined,
      amount,
      tokenAddress,
      signer,
      destination: toAddress,
      payload,
      shouldCreateRecipientAccount,
    });

    let serializedTransaction: string;

    if (account.type === 'ledger') {
      const signed = await signWithLedger(account.byChain.solana, buildSignedTransaction);
      if (typeof signed !== 'string') return signed;

      serializedTransaction = signed;
    } else {
      const privateKey = await fetchPrivateKeyString(accountId, enclaveToken, account);
      if (!privateKey) return { error: ApiCommonError.InvalidPassword };

      serializedTransaction = await buildSignedTransaction(getSignerFromPrivateKey(network, privateKey));
    }

    const broadcast = async () => {
      const txId = await sendSignedTransaction(serializedTransaction as Base58EncodedBytes, network);
      return { txId, msgHashForCexSwap: txId };
    };
    return await broadcastProviderPayment(network, options.providerPayment, () => {
      if (!proof) throw new Error('Missing signed Solana payment');
      return { origin: 'solana', proof };
    }, broadcast);
  } catch (err: any) {
    logDebugError('submitTransfer', err);
    return { error: ApiTransactionError.UnsuccesfulTransfer };
  }
}

function sendSignedDaslessTransactionToRelyer(
  transaction: string,
) {
  return callBackendPost<{
    signature: string;
  }>('/diesel/solana/signAndSend', {
    transaction,
  });
}

async function assertGaslessTransaction(
  gaslessTransaction: string,
  source: string,
  {
    toAddress, amount, tokenAddress, dieselAmount, payload,
  }: ApiSubmitGaslessTransferOptions,
) {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(gaslessTransaction));
  // Throws when accounts come from a lookup table, whose content the message does not show
  const { feePayer, instructions } = decompileTransactionMessage(
    getCompiledTransactionMessageDecoder().decode(messageBytes),
  );

  if (feePayer.address !== SOLANA_GASLESS_PAYER_ADDRESS) {
    throw new Error('Gasless transaction is not paid by the relayer');
  }

  const [accountCreation, transfer] = await buildTokenTransferInstructions(
    tokenAddress,
    amount,
    createNoopSigner(source as Address),
    toAddress,
    true,
  );
  // Compute budget instructions change only the network fee, which the relayer pays
  const unmatched: Instruction[] = instructions
    .filter(({ programAddress }) => !SOLANA_PROGRAM_IDS.computeBudget.includes(programAddress));

  const takeInstruction = (expected: Instruction) => {
    const index = unmatched.findIndex((instruction) => getIsSameInstruction(instruction, expected));
    if (index === -1) return false;

    unmatched.splice(index, 1);
    return true;
  };

  // The backend leaves the creation out when the recipient's token account exists
  takeInstruction(accountCreation);

  if (
    !takeInstruction(transfer)
    || (payload?.type === 'comment' && !takeInstruction(getAddMemoInstruction({ memo: payload.text })))
  ) {
    throw new Error('Gasless transaction does not match the confirmed transfer');
  }

  const [payment, ...rest] = unmatched;

  if (rest.length || (payment && !getIsGaslessPayment(payment, transfer, source, dieselAmount))) {
    throw new Error('Gasless transaction does more than the confirmed transfer');
  }
}

function getIsSameInstruction(a: Instruction, b: Instruction) {
  const [accountsA, accountsB] = [a.accounts ?? [], b.accounts ?? []];

  return a.programAddress === b.programAddress
    && accountsA.length === accountsB.length
    && accountsA.every(({ address }, index) => address === accountsB[index].address)
    && bytesEqual(a.data ?? new Uint8Array(), b.data ?? new Uint8Array());
}

// The relayer names the payment's recipient, so only the payer, the token and the amount can be checked
function getIsGaslessPayment(payment: Instruction, transfer: Instruction, source: string, maxAmount: bigint) {
  const { programAddress, accounts = [], data } = payment;

  if (programAddress !== transfer.programAddress || !data || data[0] !== TRANSFER_DISCRIMINATOR) return false;

  return accounts[0]?.address === transfer.accounts?.[0].address
    && accounts[2]?.address === source
    && getTransferInstructionDataDecoder().decode(data).amount <= maxAmount;
}

export async function submitGaslessTransfer(
  options: ApiSubmitGaslessTransferOptions,
): Promise<ApiSubmitGaslessTransferResult | { error: string }> {
  try {
    const {
      accountId,
      gaslessTransaction,
      enclaveToken,
    } = options;

    if (!gaslessTransaction) {
      return { error: ApiTransactionError.UnsuccesfulTransfer };
    }

    const { address } = await fetchStoredWallet(accountId, 'solana');
    await assertGaslessTransaction(gaslessTransaction, address, options);

    const signedTransaction = await signTransfer(accountId, gaslessTransaction, enclaveToken);

    if ('error' in signedTransaction) {
      return { error: ApiTransactionError.UnsuccesfulTransfer };
    }

    const { signature } = await sendSignedDaslessTransactionToRelyer(signedTransaction[0].payload.signedTx);

    return {
      txId: signature,
      msgHashForCexSwap: signature,
      localActivityParams: {
        externalMsgHashNorm: signature,
      },
    };
  } catch (err) {
    logDebugError('submitTransferWithDiesel', err);

    return { error: ApiTransactionError.UnsuccesfulTransfer };
  }
}

export async function sendSignedTransaction(
  transaction: Base58EncodedBytes,
  network: ApiNetwork,
) {
  // RPC accepts b58, but client wants branded b64
  const result = await getSolanaClient(network).sendTransaction(transaction as any).send();
  return result;
}

export async function isProviderPaymentPending(network: ApiNetwork, proof: ApiProviderPaymentProof) {
  if (!('lastValidBlockHeight' in proof)) throw new Error('Invalid Solana payment');
  const client = getSolanaClient(network);
  const height = await client.getBlockHeight({ commitment: 'finalized' }).send();
  const { value: [status] } = await client.getSignatureStatuses(
    [proof.txId as Signature], { searchTransactionHistory: true },
  ).send();
  if (status) return status.confirmationStatus !== 'finalized';
  return height <= BigInt(proof.lastValidBlockHeight);
}

export function fetchEstimateDiesel(accountId: string, tokenAddress: string): ApiFetchEstimateDieselResult {
  return DIESEL_NOT_AVAILABLE;
}

/**
 * Decides whether the transfer must be gasless and fetches the diesel estimate from the backend.
 */
async function getDiesel({
  transaction,
  accountId,
  tokenAddress,
  nativeBalance,
  tokenBalance,
  signal,
}: {
  transaction: string;
  accountId: string;
  tokenAddress: string;
  nativeBalance: bigint;
  tokenBalance: bigint;
  signal?: AbortSignal;
}): Promise<ApiFetchEstimateDieselResult> {
  const { network } = parseAccountId(accountId);

  if (network !== 'mainnet') return DIESEL_NOT_AVAILABLE;

  const storedWallet = await fetchStoredWallet(accountId, 'solana');

  const token = getTokenByAddress(tokenAddress, 'solana')!;

  if (!token.isGaslessEnabled) return DIESEL_NOT_AVAILABLE;

  if (nativeBalance >= MAX_BALANCE_WITH_CHECK_DIESEL) return DIESEL_NOT_AVAILABLE;

  try {
    const rawDiesel = await estimateDiesel(
      transaction,
      tokenAddress,
      storedWallet.address,
      signal,
    );

    const diesel: ApiFetchEstimateDieselResult = {
      status: 'available',
      amount: rawDiesel.fee_in_token === undefined
        ? undefined
        : BigInt(rawDiesel.fee_in_token),
      nativeAmount: 0n,
      remainingFee: 0n,
      realFee: BigInt(rawDiesel.fee_in_token),
      transaction: rawDiesel.transaction_with_payment_instruction,
    };

    const tokenAmount = getDieselTokenAmount(diesel);

    if (tokenAmount === 0n) {
      return diesel;
    }

    const canPayDiesel = tokenBalance >= tokenAmount;

    return canPayDiesel ? diesel : DIESEL_NOT_AVAILABLE;
  } catch (err) {
    throwIfAborted(signal);
    logDebugError('solana:getDiesel', err);

    return DIESEL_NOT_AVAILABLE;
  }
}

/** The fee is all SOL the fee payer spends besides `nativeAmount`, such as the rent of the accounts it opens */
export async function estimateTransactionFee(options: {
  network: ApiNetwork;
  serializedB64Transaction: string;
  /** SOL the transaction sends, which is not a part of the fee */
  nativeAmount?: bigint;
  signal?: AbortSignal;
}): Promise<{ fee: bigint } | { error: ApiAnyDisplayError }> {
  const emulatedTransaction = await emulateTransaction(
    options.serializedB64Transaction,
    options.network,
    options.signal,
  );

  // eslint-disable-next-line no-null/no-null
  if (emulatedTransaction && !emulatedTransaction.err && emulatedTransaction.fee !== null) {
    const fee = BigInt(emulatedTransaction.fee);
    const balanceBefore = emulatedTransaction.preBalances?.[0];
    const balanceAfter = emulatedTransaction.postBalances?.[0];

    if (balanceBefore !== undefined && balanceAfter !== undefined) {
      const spent = BigInt(balanceBefore) - BigInt(balanceAfter) - (options.nativeAmount ?? 0n);

      // Rent that a closed account returns can exceed the fee
      return { fee: bigintMax(spent, fee) };
    }

    let newATACount = 0n;

    emulatedTransaction.postTokenBalances
      .forEach((post) => {
        const pre = emulatedTransaction.preTokenBalances?.find((p) => p.accountIndex === post.accountIndex);

        if (!pre) {
          // instruction may include ATA creating, so add it as additional fee (if exists)
          newATACount++;
        }
      });

    return { fee: fee + newATACount * ATA_RENT_LAMPORTS };
  }

  const err = emulatedTransaction.err;

  if (err && (
    err['InsufficientFundsForRent']
    || err === 'AccountNotFound'
    || err === 'InvalidAccountForFee'
    || (Array.isArray(err['InstructionError']) && err['InstructionError'].some((error: any) => error.Custom === 1))
  )) {
    return { error: ApiTransactionDraftError.InsufficientBalance };
  }
  logDebugError('solana:estimateTransactionFee', options.serializedB64Transaction, emulatedTransaction.err);

  return { error: ApiCommonError.Unexpected };
}

function estimateDiesel(
  transaction: string,
  feeToken: string,
  sourceWallet: string,
  signal?: AbortSignal,
) {
  return callBackendPost<{
    fee_in_lamports: number;
    fee_in_token: number;
    signer_pubkey: string;
    payment_address: string;
    transaction_with_payment_instruction: string;
  }>('/diesel/solana/estimate', {
    transaction,
    fee_token: feeToken,
    source_wallet: sourceWallet,
    signer_key: SOLANA_GASLESS_PAYER_ADDRESS,
  }, { signal });
}

async function getTokenTransferATAs(
  tokenAddress: string,
  source: string,
  destination: string,
  tokenProgram?: Address,
) {
  const findAssociatedTypedTokenPda = tokenProgram === SOLANA_PROGRAM_IDS.token[1]
    ? findAssociatedToken2022Pda
    : findAssociatedTokenPda;

  const [sourceTokenWallet] = await findAssociatedTypedTokenPda({
    mint: tokenAddress as Address,
    owner: source as Address,
    tokenProgram: tokenProgram ?? SOLANA_PROGRAM_IDS.token[0] as Address,
  });

  const [destinationTokenWallet] = await findAssociatedTypedTokenPda({
    mint: tokenAddress as Address,
    owner: destination as Address,
    tokenProgram: tokenProgram ?? SOLANA_PROGRAM_IDS.token[0] as Address,
  });

  return { sourceTokenWallet, destinationTokenWallet };
}

function getTokenProgram(tokenAddress: string) {
  const token = getTokenById(buildTokenId('solana', tokenAddress));
  return SOLANA_PROGRAM_IDS.token[token?.type === 'token_2022' ? 1 : 0] as Address;
}

/** SOL that opening the token account of `owner` takes, or `undefined` if the node does not answer */
async function fetchTokenAccountCost(client: SolanaClient, tokenAddress: string, owner: string) {
  const { destinationTokenWallet } = await getTokenTransferATAs(
    tokenAddress, owner, owner, getTokenProgram(tokenAddress),
  );

  try {
    const [rent, { value: account }] = await Promise.all([
      client.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE).send(),
      client.getAccountInfo(destinationTokenWallet, { encoding: 'base64' }).send(),
    ]);

    // SOL sent to the address before the account is opened counts towards the rent
    const prefunded = account?.owner === SOLANA_PROGRAM_IDS.system[0] ? account.lamports : 0n;
    return bigintMax(rent - prefunded, 0n);
  } catch (err) {
    logDebugError('solana:fetchTokenAccountCost', err);
    return undefined;
  }
}

type TransactionOptions<T> = {
  amount: bigint;
  tokenAddress?: string;
  nfts?: ApiNft[];
  destination: string;
  payload: ApiTransferPayload | undefined;
  isNftBurn?: boolean;
  isGasless?: boolean;
  /** Whether a token transfer opens the recipient's token account when it is missing, paying its rent; true if unset */
  shouldCreateRecipientAccount?: boolean;
} & T;

async function buildTokenTransferInstructions(
  tokenAddress: string,
  amount: bigint,
  signer: TransactionSigner<string>,
  destination: string,
  isGasless?: boolean,
  shouldCreateRecipientAccount = true,
) {
  const payloadInstructions: Instruction[] = [];

  const token = getTokenById(buildTokenId('solana', tokenAddress));
  const tokenProgram = getTokenProgram(tokenAddress);

  const {
    sourceTokenWallet,
    destinationTokenWallet,
  } = await getTokenTransferATAs(
    tokenAddress,
    signer.address,
    destination,
    tokenProgram,
  );

  if (shouldCreateRecipientAccount) {
    const createATAInstruction = token?.type === 'token_2022'
      ? getCreateAssociatedToken2022IdempotentInstructionAsync
      : getCreateAssociatedTokenIdempotentInstructionAsync;

    payloadInstructions.push(
      await createATAInstruction({
        payer: isGasless ? createNoopSigner(SOLANA_GASLESS_PAYER_ADDRESS as Address) : signer,
        mint: tokenAddress as Address,
        owner: destination as Address,
        tokenProgram,
      }),
    );
  }

  if (token?.type === 'token_2022') {
    payloadInstructions.push(
      getTransferCheckedInstruction({
        source: sourceTokenWallet,
        destination: destinationTokenWallet,
        authority: signer,
        amount,
        decimals: token?.decimals ?? 9,
        mint: tokenAddress as Address,
      }),
    );
  } else {
    payloadInstructions.push(
      getTransferInstruction({
        source: sourceTokenWallet,
        destination: destinationTokenWallet,
        authority: signer,
        amount,
      }),
    );
  }

  return payloadInstructions;
}

async function buildNftTransferInstructions(
  network: ApiNetwork,
  nfts: ApiNft[],
  signer: TransactionSigner<string>,
  destination: string,
  isNftBurn?: boolean,
) {
  const payloadInstructions: Instruction[] = [];

  await Promise.all(nfts.map(async (nft) => {
    let transferInstruction: Instruction | undefined = undefined;

    switch (true) {
      case !!nft.compression: {
        const proof = await getAssetProof(network, nft.address);

        const canopyDepth = await getCanopyDepth(network, proof.tree_id);

        if (isNftBurn) {
          transferInstruction = await burnCNFT({
            tree: nft.compression.tree,
            owner: signer.address,
            root: proof.root,
            dataHash: nft.compression.dataHash,
            creatorHash: nft.compression.creatorHash,
            index: nft.compression.leafId,
            proof: proof.proof,
            canopyDepth,
          });
        } else {
          transferInstruction = await transferCNFT({
            tree: nft.compression.tree,
            owner: signer.address,
            newOwner: destination,
            root: proof.root,
            dataHash: nft.compression.dataHash,
            creatorHash: nft.compression.creatorHash,
            index: nft.compression.leafId,
            proof: proof.proof,
            canopyDepth,
          });
        }

        break;
      }
      case nft.interface === 'default': {
        if (isNftBurn) {
          const [sourceTokenWallet] = await findAssociatedTokenPda({
            mint: nft.address as Address,
            owner: signer.address as Address,
            tokenProgram: TOKEN_PROGRAM_ADDRESS,
          });

          transferInstruction = await burnLegacyNft({
            mint: nft.address,
            owner: signer.address,
            ownerTokenAccount: sourceTokenWallet,
            collectionAddress: nft.collectionAddress,
          });
        } else {
          const {
            sourceTokenWallet,
            destinationTokenWallet,
          } = await getTokenTransferATAs(nft.address, signer.address, destination);

          payloadInstructions.push(
            await getCreateAssociatedTokenIdempotentInstructionAsync({
              payer: signer,
              mint: nft.address as Address,
              owner: destination as Address,
            }),
          );

          transferInstruction = await getPnftTransferInstruction({
            mint: nft.address,
            source: signer.address,
            destination,
            sourceToken: sourceTokenWallet,
            destinationToken: destinationTokenWallet,
          });
        }

        break;
      }
      default: {
        if (isNftBurn) {
          transferInstruction = burnMPLCoreNft({
            asset: nft.address,
            owner: signer.address,
            collection: nft.collectionAddress,
          });
        } else {
          transferInstruction = getMplCoreTransferInstruction(
            nft.address,
            signer.address,
            destination,
            nft.collectionAddress,
          );
        }
      }
        break;
    }

    payloadInstructions.push(transferInstruction);
  }));

  return payloadInstructions;
}

async function getIsTokenAccount(network: ApiNetwork, address: string, signal?: AbortSignal) {
  // Method for single account doesn't support base64 encoding
  const accountInfo = await getSolanaClient(network).getMultipleAccounts(
    [address as Address],
    { encoding: 'base64' },
  ).send({ abortSignal: signal });
  const owner = accountInfo.value?.[0]?.owner;

  return owner !== undefined && SOLANA_PROGRAM_IDS.token.includes(owner);
}

export async function getCanopyDepth(network: ApiNetwork, treeAddress: string) {
  // Method for single account doesn't support base64 encoding
  const accountInfo = await (getSolanaClient(network).getMultipleAccounts(
    [treeAddress as Address],
    { encoding: 'base64' },
  )).send();

  if (!accountInfo.value?.length) return 0;

  const data = accountInfo.value[0]?.data;
  const base64String = data?.[0] ?? '';

  return getCanopyDepthFromAccountData(base64String);
}

export async function buildTransaction(
  client: SolanaClient,
  network: ApiNetwork,
  options: TransactionOptions<{
    type: 'real';
    signer: TransactionPartialSigner;
    onSigned?: (signature: Signature, lastValidBlockHeight: bigint) => void;
  }> | TransactionOptions<{
    type: 'simulation';
    source: string;
  }>,
  signal?: AbortSignal,
) {
  // We don't have access to privateKey on simulation step, so we create fake signer by publicKey(address) only
  const signer = options.type === 'simulation' ? createNoopSigner(options.source as Address) : options.signer;

  const { value: latestBlockhash } = await client.getLatestBlockhash().send({ abortSignal: signal });

  let payloadInstructions: Instruction[] = [];

  switch (true) {
    case !!options.tokenAddress: {
      const tokenTransferInstructions = await buildTokenTransferInstructions(
        options.tokenAddress,
        options.amount,
        signer,
        options.destination,
        options.isGasless,
        options.shouldCreateRecipientAccount,
      );

      payloadInstructions = [...payloadInstructions, ...tokenTransferInstructions];
      break;
    }

    case !!options.nfts: {
      const nftTransferInstructions = await buildNftTransferInstructions(
        network,
        options.nfts,
        signer,
        options.destination,
        options.isNftBurn,
      );
      payloadInstructions = [...payloadInstructions, ...nftTransferInstructions];

      break;
    }

    default: {
      payloadInstructions.push(
        getTransferSolInstruction({
          source: signer,
          destination: options.destination as Address,
          amount: options.amount,
        }),
      );
      break;
    }
  }

  if (options.payload?.type === 'comment') {
    payloadInstructions.unshift(
      getAddMemoInstruction({
        memo: options.payload.text,
      }),
    );
  }

  const transactionMessage = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(
      options.isGasless ? createNoopSigner(SOLANA_GASLESS_PAYER_ADDRESS as Address) : signer,
      m,
    ),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstructions(
      payloadInstructions,
      m,
    ),
  );

  let compiledTransaction: Transaction | undefined = undefined;

  if (options.type === 'real') {
    compiledTransaction = await signTransactionMessageWithSigners(transactionMessage);
    options.onSigned?.(getSignatureFromTransaction(compiledTransaction), latestBlockhash.lastValidBlockHeight);
  } else {
    compiledTransaction = compileTransaction(transactionMessage);
  }

  const signedBytes = getTransactionEncoder().encode(compiledTransaction);

  const decoder = options.type === 'real' ? getBase58Decoder() : getBase64Decoder();

  return decoder.decode(signedBytes);
}
