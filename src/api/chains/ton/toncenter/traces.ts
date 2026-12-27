import type { ApiNetwork } from '../../../types';
import type { AddressBook, MetadataMap, Trace } from './types';

import { callToncenterV3 } from './other';

export type TracesResponse = {
  traces: Trace[];
  address_book: AddressBook;
  metadata: MetadataMap;
};

type FetchTraceResult = {
  trace?: Trace;
  addressBook: AddressBook;
  metadata: MetadataMap;
};

export async function fetchTrace(options: {
  network: ApiNetwork;
  msgHashNormalized: string;
  isActionPending?: boolean;
  signal?: AbortSignal;
}): Promise<FetchTraceResult> {
  const {
    network, msgHashNormalized, isActionPending, signal,
  } = options;

  const response = await callToncenterV3<TracesResponse>(
    network,
    isActionPending ? '/pendingTraces' : '/traces',
    {
      [isActionPending ? 'ext_msg_hash' : 'msg_hash']: msgHashNormalized,
      include_actions: true,
    },
    signal,
  );

  return {
    trace: response.traces[0],
    addressBook: response.address_book,
    metadata: response.metadata,
  };
}

/**
 * Fetches the trace by a hash of an unknown type (e.g., from a deeplink): the trace id, the hash of any transaction of
 * the trace or a message hash. The trace id is the hash of the root transaction, so `tx_hash` finds it too.
 */
export async function fetchTraceByIdOrHash(options: {
  network: ApiNetwork;
  txId: string;
}): Promise<FetchTraceResult> {
  const { network, txId } = options;

  const resultByTxHash = await fetchTraceByTxHash({ network, txHash: txId });
  if (resultByTxHash.trace) return resultByTxHash;

  return fetchTrace({ network, msgHashNormalized: txId });
}

export async function fetchTraceByTxHash(options: {
  network: ApiNetwork;
  txHash: string;
}): Promise<FetchTraceResult> {
  const { network, txHash } = options;

  const response = await callToncenterV3<TracesResponse>(
    network,
    '/traces',
    {
      tx_hash: txHash,
      include_actions: true,
    },
  );

  return {
    trace: response.traces[0],
    addressBook: response.address_book,
    metadata: response.metadata,
  };
}
