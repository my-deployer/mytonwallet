import type { UTXOChain } from '../../types';

export type UtxoAddressInfo = {
  page?: number;
  totalPages?: number;
  itemsOnPage?: number;
  address: string;
  balance: string;
  unconfirmedBalance?: string;
  txs: number;
  txids: string[];
  transactions?: UtxoTransaction[];
};

export type UtxoTransactionVin = {
  txid?: string;
  vout?: number;
  addresses?: string[];
  isAddress?: boolean;
  isOwn?: boolean;
  value?: string;
  n?: number;
  sequence?: number;
};

export type UtxoTransactionVout = {
  value: string;
  n: number;
  addresses?: string[];
  isAddress?: boolean;
  isOwn?: boolean;
  hex?: string;
  /** Present with `?spending=true` once a block includes the transaction that spends this output */
  spentHeight?: number;
};

export type UtxoTransaction = {
  txid: string;
  version?: number;
  vin: UtxoTransactionVin[];
  vout: UtxoTransactionVout[];
  blockHash?: string;
  blockHeight?: number;
  blockTime?: number;
  confirmations?: number;
  value?: string;
  valueIn?: string;
  fees?: string;
  /** The raw transaction */
  hex?: string;
};

export type UtxoListItem = {
  txid: string;
  vout: number;
  value: string;
  height?: number;
  confirmations?: number;
  coinbase?: boolean;
  address?: string;
};

export type UtxoListResponse = UtxoListItem[];

export type UtxoSendTxResponse = {
  result?: string;
};

export type UtxoSocketClientMessage = {
  id: string;
  method: string;
  params?: Record<string, unknown>;
};

export type UtxoSocketServerMessage = {
  id?: string;
  error?: unknown;
  data?: {
    error?: unknown;
    subscribed?: boolean;
    address?: string;
    tx?: UtxoTransaction;
  };
};

export type UtxoWatchedWallet = {
  address: string;
  chain: UTXOChain;
};
