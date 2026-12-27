import { PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY as STORAGE_KEY } from './config';
import { logDebugError } from '../util/logs';
import { createTaskQueue } from '../util/schedulers';
import { readLocalRecord, writeLocalRecord } from './storage/localRecords';
import * as enclave from './enclave';

type PendingRemoval = { id: string; fingerprint: string; isWaitingForSdk?: boolean; requestId?: string };

// A full localStorage must not prevent removal in the current session. Never use a fresh fingerprint after the SDK call.
const unsavedRemovals = new Map<string, PendingRemoval>();
const journalWrites = createTaskQueue();

/**
 * A removal recorded before the SDK removes the account waits for the SDK. The Enclave cannot read the accounts that
 * the SDK stores, so its own retry skips such a removal. `settleSecretRemovals` decides it with the account IDs that
 * the UI reads from the SDK: it removes the secret when the SDK stores no account with the ID and drops the removal
 * otherwise.
 */
export async function prepareSecretRemovals(ids: string[], requestId: string) {
  const preparedIds: string[] = [];
  for (const id of ids) {
    try {
      const fingerprint = await enclave.getSecretFingerprint(id);
      if (!fingerprint) continue;

      await addPendingRemoval({ id, fingerprint, isWaitingForSdk: true, requestId });
      preparedIds.push(id);
    } catch (err) {
      logDebugError('Enclave: prepare secret removal', err);
    }
  }

  return preparedIds;
}

export function cancelSecretRemovals(requestId: string) {
  return updatePendingRemovals((removals) => removals.filter((removal) => removal.requestId !== requestId));
}

export async function settleSecretRemovals(storedAccountIds: string[]) {
  await updatePendingRemovals((removals) => removals
    .filter((removal) => !removal.isWaitingForSdk || !storedAccountIds.includes(removal.id))
    .map(({ id, fingerprint }) => ({ id, fingerprint })));

  return removePendingSecrets();
}

/**
 * The SDK may already have given the ID to a new wallet. Only the fingerprint saved before the SDK call is valid.
 * A copy cancels its predecessor's record. Queue the removal before yielding, so a later copy runs after it.
 */
export async function removeSecret(id: string, requestId: string) {
  await removePendingSecrets();

  const removal = readPendingRemovals().find((pending) => (
    pending.id === id && pending.requestId === requestId && pending.isWaitingForSdk
  ));
  if (!removal) return;

  try {
    await enclave.removeSecretIfStored(id, removal.fingerprint);
  } catch (err) {
    await updatePendingRemovals((removals) => removals.map((pending) => (
      checkIsSameRemoval(pending, removal) ? { id, fingerprint: removal.fingerprint } : pending
    )));
    throw err;
  }

  await updatePendingRemovals((removals) => removals.filter((pending) => !checkIsSameRemoval(pending, removal)));
}

export async function removePendingSecrets() {
  for (const removal of readPendingRemovals().filter(({ isWaitingForSdk }) => !isWaitingForSdk)) {
    // This check and the call to `removeSecretIfStored` run in one synchronous step, and the call queues the removal
    // at once. So `duplicateSecret` either cancels the removal before the check or saves its copy after the removal.
    if (!readPendingRemovals().some((pending) => checkIsSameRemoval(pending, removal))) continue;

    try {
      await enclave.removeSecretIfStored(removal.id, removal.fingerprint);
      await updatePendingRemovals((removals) => removals.filter((pending) => !checkIsSameRemoval(pending, removal)));
    } catch (err) {
      logDebugError('Enclave: remove a pending secret', err);
    }
  }
}

/**
 * A copy has the same ciphertext as its source, so it also has the same fingerprint. A removal that is still pending
 * for an earlier copy under `toId` would remove the new copy. So that removal is cancelled before the copy is saved,
 * and it is restored when the copy fails.
 */
export async function duplicateSecret(fromId: string, toId: string) {
  const cancelledRemovals = await journalWrites.run(async () => {
    const removals = loadPendingRemovals();
    const cancelled = removals.filter((removal) => removal.id === toId);
    if (cancelled.length) await savePendingRemovals(removals.filter((removal) => removal.id !== toId));

    return cancelled;
  });

  try {
    await enclave.duplicateSecret(fromId, toId);
  } catch (err) {
    await updatePendingRemovals((removals) => (
      removals.some((removal) => removal.id === toId) ? removals : [...removals, ...cancelledRemovals]
    ));
    throw err;
  }
}

function addPendingRemoval(removal: PendingRemoval) {
  return updatePendingRemovals((removals) => [...removals.filter(({ id }) => id !== removal.id), removal]);
}

function loadPendingRemovals(): PendingRemoval[] {
  const removals: unknown = JSON.parse(readLocalRecord(STORAGE_KEY) ?? '[]');
  if (!Array.isArray(removals)) throw new Error('Invalid secret removal journal');
  const saved = removals.filter(checkIsPendingRemoval);
  if (!unsavedRemovals.size) return saved;

  return [...saved.filter(({ id }) => !unsavedRemovals.has(id)), ...unsavedRemovals.values()];
}

async function savePendingRemovals(removals: PendingRemoval[]) {
  await writeLocalRecord(STORAGE_KEY, removals.length ? JSON.stringify(removals) : undefined);
  unsavedRemovals.clear();
}

function readPendingRemovals(): PendingRemoval[] {
  try {
    return loadPendingRemovals();
  } catch (err) {
    logDebugError('Enclave: read pending secret removals', err);
    return [...unsavedRemovals.values()];
  }
}

function updatePendingRemovals(update: (removals: PendingRemoval[]) => PendingRemoval[]) {
  return journalWrites.run(async () => {
    try {
      await savePendingRemovals(update(loadPendingRemovals()));
    } catch (err) {
      logDebugError('Enclave: save pending secret removals', err);
      const next = update([...unsavedRemovals.values()]);
      unsavedRemovals.clear();
      for (const removal of next) unsavedRemovals.set(removal.id, removal);
    }
  });
}

function checkIsPendingRemoval(value: unknown): value is PendingRemoval {
  const removal = value as Partial<PendingRemoval> | null;
  return typeof removal?.id === 'string' && typeof removal.fingerprint === 'string';
}

function checkIsSameRemoval(first: PendingRemoval, second: PendingRemoval) {
  return first.id === second.id && first.fingerprint === second.fingerprint
    && first.isWaitingForSdk === second.isWaitingForSdk && first.requestId === second.requestId;
}
