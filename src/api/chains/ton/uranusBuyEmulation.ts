import { Cell } from '@ton/core';

import type { EmulationResponse } from './toncenter/emulation';

import { areAddressesEqual } from './util/tonCore';
import {
  checkPriceDrift, collectTraceTransactions, isSuccessful, requireCondition, requireSignerTransaction,
} from './uranusEmulation';

const INTERNAL_TRANSFER_OPCODE = 0x178d4519;

/** Verifies the mint caused by the exact signed buy against the on-chain emulation. */
export function validateUranusBuyEmulation(options: {
  trace: EmulationResponse;
  signerAddress: string;
  masterAddress: string;
  ownerJettonWallet: string;
  buyPayload: Cell;
  minimalAmountOut: bigint;
  slippage: number;
}) {
  const {
    trace, signerAddress, masterAddress, ownerJettonWallet,
    buyPayload, minimalAmountOut, slippage,
  } = options;
  const transactions = collectTraceTransactions(trace, 'buy');
  const masterTransactions = transactions.filter((tx) => areAddressesEqual(tx.account, masterAddress)
    && tx.in_msg.source && areAddressesEqual(tx.in_msg.source, signerAddress)
    && tx.in_msg.destination && areAddressesEqual(tx.in_msg.destination, masterAddress));
  requireCondition(masterTransactions.length === 1, 'exactly one direct master transaction is required', 'buy');
  const masterTx = masterTransactions[0];
  requireCondition(isSuccessful(masterTx), 'master transaction failed or bounced', 'buy');

  requireSignerTransaction(transactions, signerAddress, masterTx.in_msg.hash, 'buy');
  const buyBody = masterTx.in_msg.message_content?.body;
  requireCondition(!!buyBody, 'master input body is missing', 'buy');
  let parsedBuyBody: Cell;
  try {
    parsedBuyBody = Cell.fromBase64(buyBody);
  } catch {
    throw new Error('Uranus memepad buy emulation: master input body is invalid');
  }
  requireCondition(parsedBuyBody.hash().equals(buyPayload.hash()), 'master input differs from the signed buy', 'buy');

  const mintMessages = masterTx.out_msgs.filter((message) => message.opcode === '0x178d4519');
  requireCondition(mintMessages.length === 1, 'exactly one mint message is required', 'buy');
  const mint = mintMessages[0];
  requireCondition(!!mint.source && areAddressesEqual(mint.source, masterAddress)
    && !!mint.destination && areAddressesEqual(mint.destination, ownerJettonWallet)
    && !mint.bounced, 'mint does not target the signer jetton wallet', 'buy');
  const receivingWalletTx = transactions.find((tx) => areAddressesEqual(tx.account, ownerJettonWallet)
    && tx.in_msg.hash === mint.hash);
  requireCondition(!!receivingWalletTx && isSuccessful(receivingWalletTx),
    'jetton wallet did not accept the mint', 'buy');

  let emulatedOut: bigint;
  try {
    const slice = Cell.fromBase64(mint.message_content.body).beginParse();
    requireCondition(slice.loadUint(32) === INTERNAL_TRANSFER_OPCODE, 'mint opcode is invalid', 'buy');
    slice.loadUintBig(64); // query_id
    emulatedOut = slice.loadCoins();
  } catch {
    throw new Error('Uranus memepad buy emulation: mint body is invalid');
  }
  requireCondition(emulatedOut > 0n, 'mint output must be positive', 'buy');

  checkPriceDrift(emulatedOut, minimalAmountOut, slippage, 'buy');
  return emulatedOut;
}
