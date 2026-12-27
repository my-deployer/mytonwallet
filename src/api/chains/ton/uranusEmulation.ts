import type { EmulationResponse } from './toncenter/emulation';
import type { TraceDetail, Transaction } from './toncenter/types';

import { areAddressesEqual } from './util/tonCore';

type UranusSide = 'buy' | 'sell';

// One percentage point allows a modest favorable price move between estimate and emulation.
const PRICE_DRIFT_BPS = 100;

export class UranusPriceDriftError extends Error {
  constructor() {
    super('Uranus memepad emulation: signed minimum is below independent price bound');
  }
}

export function requireCondition(isConditionMet: boolean, message: string, side: UranusSide): asserts isConditionMet {
  if (!isConditionMet) throw new Error(`Uranus memepad ${side} emulation: ${message}`);
}

export function isSuccessful(transaction: Transaction) {
  const { description } = transaction;
  return description.type === 'ord'
    && !description.aborted
    && !transaction.in_msg.bounced
    && description.compute_ph?.success === true
    && description.action?.success === true;
}

export function collectTraceTransactions(trace: EmulationResponse, side: UranusSide): Transaction[] {
  const transactions: Transaction[] = [];
  const visit = (node: TraceDetail) => {
    const transaction = trace.transactions[node.tx_hash];
    requireCondition(!!transaction, 'trace transaction is missing', side);
    transactions.push(transaction);
    node.children.forEach(visit);
  };
  visit(trace.trace);
  return transactions;
}

/** The signer's wallet must have sent the message with this hash and succeeded */
export function requireSignerTransaction(
  transactions: Transaction[], signerAddress: string, messageHash: string, side: UranusSide,
) {
  const signerTransaction = transactions.find((transaction) => areAddressesEqual(transaction.account, signerAddress)
    && transaction.out_msgs.some((message) => message.hash === messageHash));
  requireCondition(!!signerTransaction && isSuccessful(signerTransaction),
    'signed wallet transaction is missing or failed', side);
}

export function checkPriceDrift(
  emulatedOut: bigint, minimalAmountOut: bigint, slippage: number, side: UranusSide,
) {
  const slippageBps = Math.round(slippage * 100);
  requireCondition(Number.isInteger(slippageBps) && slippageBps >= 0
    && slippageBps + PRICE_DRIFT_BPS < 10_000, 'slippage is invalid', side);

  const minimumFromEmulation = emulatedOut * BigInt(10_000 - slippageBps - PRICE_DRIFT_BPS) / 10_000n;
  if (minimalAmountOut < minimumFromEmulation) throw new UranusPriceDriftError();
}
