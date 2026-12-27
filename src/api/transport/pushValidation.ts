import type { BackendTransportPushEventMap } from './types';

import { getIsSupportedChain } from '../../util/chain';

// A push is checked to be what its event names before anything reads it: the backend is not trusted with that, so a
// push can neither pass for an update of another kind nor break the code that applies it

export function isBalancesPush(push: unknown): push is BackendTransportPushEventMap['balances'] {
  return isRecord(push)
    && push.type === 'updateBalances'
    && typeof push.accountId === 'string'
    && getIsSupportedChain(push.chain as string | undefined)
    && isRecord(push.balances)
    && Object.values(push.balances).every((balance) => typeof balance === 'bigint')
    && isOptionalDictionary(push.tokens);
}

export function isActivitiesPush(push: unknown): push is BackendTransportPushEventMap['activities'] {
  return isRecord(push)
    && push.type === 'newActivities'
    && typeof push.accountId === 'string'
    && (push.chain === undefined || getIsSupportedChain(push.chain as string))
    && isListOfRecords(push.activities)
    && (push.pendingActivities === undefined || isListOfRecords(push.pendingActivities))
    && isOptionalDictionary(push.tokens)
    && isOptionalDictionary(push.nfts);
}

export function isNftsPush(push: unknown): push is BackendTransportPushEventMap['nfts'] {
  if (!isRecord(push) || typeof push.accountId !== 'string' || !getIsSupportedChain(push.chain as string | undefined)) {
    return false;
  }

  return push.isReset === true || (
    isListOfRecords(push.nfts)
    && Array.isArray(push.removedAddresses)
    && push.removedAddresses.every((address) => typeof address === 'string')
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isListOfRecords(value: unknown) {
  return Array.isArray(value) && value.every(isRecord);
}

/** A sidecar: the payloads the push refers to, by their key */
function isOptionalDictionary(value: unknown) {
  return value === undefined || (isRecord(value) && Object.values(value).every(isRecord));
}
