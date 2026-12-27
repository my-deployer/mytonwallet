import generateUniqueId from '../../util/generateUniqueId';
import { logDebugError } from '../../util/logs';
import { callApi } from '../../api';
import { enclave } from '../../enclave';

async function prepareAccountSecrets(accountIds: string[], requestId: string) {
  try {
    return await enclave.prepareSecretRemovals(accountIds, requestId);
  } catch (err) {
    logDebugError('prepareAccountSecrets', err);
    return [];
  }
}

export async function removeAccountsAndSecrets(
  accountIds: string[], removeAccounts: () => Promise<unknown>, shouldResetEnclave = false,
) {
  const requestId = generateUniqueId();
  await prepareAccountSecrets(accountIds, requestId);

  try {
    await removeAccounts();
  } catch (err) {
    await cancelPreparedSecrets(requestId);
    throw err;
  }

  if (shouldResetEnclave) {
    // Keep the journal until the reset succeeds. A restart can remove the secrets without losing the App Lock key.
    await enclave.reset();
    await cancelPreparedSecrets(requestId);
    return;
  }

  await removePreparedSecrets(accountIds, requestId);
}

async function cancelPreparedSecrets(requestId: string) {
  try {
    await enclave.cancelSecretRemovals(requestId);
  } catch (err) {
    logDebugError('cancelPreparedSecrets', err);
  }
}

/** View and Ledger accounts do not use the secret left under a reused ID. */
export async function removeAccountSecrets(accountIds: string[]) {
  const requestId = generateUniqueId();
  const preparedIds = await prepareAccountSecrets(accountIds, requestId);
  if (!preparedIds.length) return;

  // The ID may have changed hands while we read the secret. Only a wallet without a mnemonic can discard it.
  const stored = await callApi('fetchStoredAccountIds');
  if (!stored) return;

  await removePreparedSecrets(preparedIds.filter((id) => stored.withoutSecretIds.includes(id)), requestId);
}

async function removePreparedSecrets(accountIds: string[], requestId: string) {
  for (const id of accountIds) {
    try {
      await enclave.removeSecret(id, requestId);
    } catch (err) {
      logDebugError('removeAccountSecrets', err);
    }
  }
}

/** The accounts come from the SDK, because `global` can still hold a wallet that the SDK has removed */
export async function settleAccountSecretRemovals() {
  const stored = await callApi('fetchStoredAccountIds');
  if (!stored) return;

  try {
    await enclave.settleSecretRemovals(stored.accountIds);
  } catch (err) {
    logDebugError('settleAccountSecretRemovals', err);
  }

  // The SDK write survives a closed popup or a failed fingerprint read, even when there is no removal record.
  if (stored.withoutSecretIds.length) await removeAccountSecrets(stored.withoutSecretIds);
}
