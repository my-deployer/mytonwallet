import type { TransactionRequest, Wallet } from 'ethers';
import { Interface, isError, Transaction } from 'ethers';

import type { RecordedPayment } from '../../common/providerPayment';
import type {
  ApiNetwork, ApiPerpsCctpDeposit, ApiProviderPaymentProof,
  ApiSubmitGasfullTransferOptions, EVMChain,
} from '../../types';
import type { PerpsSigner } from './perps';
import { ApiTransactionError, EvmSmartAccountError } from '../../types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import { getChainConfig } from '../../../util/chain';
import { fromDecimal } from '../../../util/decimals';
import { logDebugError } from '../../../util/logs';
import { getEvmProvider } from './util/client';
import { PERPS_CCTP_DEPOSIT_CHAIN } from '../../common/perps';
import {
  getProviderPaymentKey, hasPendingProviderPayment, readRecordedPayment, sendProviderPayment, withProviderPaymentLock,
} from '../../common/providerPayment';
import { storage } from '../../storages';
import { buildSignedPerpsCctpBatchCalls, submitPerpsCctpDepositTransfer } from './perps';

const usdc = new Interface(['function authorizationState(address authorizer, bytes32 nonce) view returns (bool)']);

/** A transaction stays pending until it has a receipt or its nonce is used. A USDC authorization until it expires. */
export async function isProviderPaymentPending(
  chain: EVMChain, network: ApiNetwork, proof: ApiProviderPaymentProof,
) {
  const provider = getEvmProvider(network, chain);

  if ('nonce' in proof) {
    if (await provider.getTransactionReceipt(proof.txId)) return false;
    return await provider.getTransactionCount(proof.from, 'latest') <= proof.nonce;
  }

  if (!('validBefore' in proof) || chain !== PERPS_CCTP_DEPOSIT_CHAIN) throw new Error('Invalid EVM payment');
  const block = await provider.getBlock('latest');
  if (!block) return true;
  if (BigInt(block.timestamp) >= BigInt(proof.validBefore)) return false;
  const data = usdc.encodeFunctionData('authorizationState', [proof.from, proof.txId]);
  const result = await provider.call({ to: ARBITRUM_USDC_MAINNET.tokenAddress, data, blockTag: block.number });
  return !usdc.decodeFunctionResult('authorizationState', result)[0];
}

/** Saves the locally signed hash before the node sees the bytes. A lost reply still has a history entry */
export async function submitEvmProviderPayment(
  chain: EVMChain, network: ApiNetwork, signer: Wallet, transaction: TransactionRequest,
  payment: NonNullable<ApiSubmitGasfullTransferOptions['providerPayment']>,
) {
  const { address } = payment;
  return withProviderPaymentLock(network, address, async () => {
    let previous: RecordedPayment | undefined;
    if (await hasPendingProviderPayment(network, address)) {
      const saved = await readRecordedPayment(network, address);
      if (!saved || saved.origin !== chain || !('nonce' in saved.proof) || saved.proof.txId !== payment.retryHash
        || saved.proof.from !== signer.address
        || await getEvmProvider(network, chain).getTransaction(saved.proof.txId)) {
        return { error: EvmSmartAccountError.UserOperationPending };
      }
      previous = saved;
    } else if (payment.retryHash) {
      return { error: 'PerpsReviewChanged' };
    }
    // Even if a different node still holds the missing transaction, only one can consume this nonce
    const previousNonce = previous && 'nonce' in previous.proof ? previous.proof.nonce : undefined;
    const populated = await signer.populateTransaction(
      previousNonce === undefined ? transaction : { ...transaction, nonce: previousNonce },
    );
    const raw = await signer.signTransaction(populated);
    const { hash, nonce } = Transaction.from(raw);
    if (!hash) throw new Error('PerpsReviewChanged');
    const record = { origin: chain, proof: { txId: hash, from: signer.address, nonce } };
    return sendProviderPayment(network, payment, record, previous, async () => {
      try {
        await getEvmProvider(network, chain).broadcastTransaction(raw);
        return { txId: hash, msgHashForCexSwap: hash };
      } catch (err) {
        if (isError(err, 'INSUFFICIENT_FUNDS')) return { error: ApiTransactionError.InsufficientBalance };
        if (isError(err, 'REPLACEMENT_UNDERPRICED')
          || (isError(err, 'UNSUPPORTED_OPERATION') && err.operation === 'eth_sendRawTransaction')) {
          return { error: ApiTransactionError.UnsuccesfulTransfer };
        }
        throw err;
      }
    });
  });
}

/** The most the user approved for the network fee, in ETH or in USDC, and the end of that approval */
export type CctpDepositReview = { networkFee: { amount: string; symbol: string }; expiresAt: number };

/** Sends the CCTP burn of a unified balance deposit, capped at the reviewed network fee */
export async function submitCctpBalanceDeposit(
  signer: PerpsSigner, deposit: ApiPerpsCctpDeposit, { networkFee, expiresAt }: CctpDepositReview,
) {
  return withCctpPayment(signer, deposit, async (record) => {
    if (Date.now() >= expiresAt) throw new Error('PerpsQuoteExpired');
    const needsGasless = networkFee.symbol === ARBITRUM_USDC_MAINNET.symbol;
    const feeToken = needsGasless ? ARBITRUM_USDC_MAINNET : getChainConfig(PERPS_CCTP_DEPOSIT_CHAIN).nativeToken;
    if (networkFee.symbol !== feeToken.symbol) throw new Error('PerpsReviewChanged');
    const calls = await buildSignedPerpsCctpBatchCalls(signer, deposit);

    return submitPerpsCctpDepositTransfer(signer, calls, {
      needsGasless,
      gasToken: needsGasless ? ARBITRUM_USDC_MAINNET.tokenAddress : undefined,
      maxCostLimit: fromDecimal(networkFee.amount, feeToken.decimals),
      onSigned: record,
    });
  }, expiresAt);
}

/** Both a balance deposit and a position burn can land after the bundler loses its reply. */
export function withCctpPayment(
  signer: PerpsSigner, deposit: ApiPerpsCctpDeposit,
  send: (record: () => Promise<void>) => ReturnType<typeof submitPerpsCctpDepositTransfer>,
  expiresAt?: number,
) {
  const { network, address } = signer;
  const key = getProviderPaymentKey(network, address);
  return withProviderPaymentLock(network, address, async () => {
    if (await hasPendingProviderPayment(network, address)) {
      return { error: EvmSmartAccountError.UserOperationPending };
    }
    let isRecorded = false;
    const result = await send(async () => {
      if (expiresAt !== undefined && Date.now() >= expiresAt) throw new Error('PerpsQuoteExpired');
      const { nonce, validBefore } = deposit.permitData.values;
      await storage.setItem(key, {
        origin: PERPS_CCTP_DEPOSIT_CHAIN,
        proof: { txId: String(nonce), from: address, validBefore: String(validBefore) },
      } satisfies RecordedPayment);
      isRecorded = true;
    });
    if (!isRecorded && expiresAt !== undefined && Date.now() >= expiresAt) throw new Error('PerpsQuoteExpired');
    if (isRecorded && 'error' in result && result.error !== EvmSmartAccountError.UserOperationFailed) {
      return { isPending: true } as const;
    }

    // A confirmed result releases the authorization. If cleanup fails, the next deposit checks it on chain.
    if (isRecorded) {
      await storage.removeItem(key).catch((err: unknown) => logDebugError('withCctpPayment', err));
    }
    return result;
  });
}
