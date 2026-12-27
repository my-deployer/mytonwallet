import type { GlobalState } from '../types';

import { MIN_STORAGE_VERSION_FOR_AUTH_BYPASS } from '../../config';
import { selectHasPassword } from './accounts';

export function selectIsEnclaveSessionValid(global: GlobalState) {
  return (global.enclaveSession?.validUntil ?? 0) > Date.now();
}

export function selectEnclaveToken(global: GlobalState) {
  return global.enclaveSession?.token;
}

/**
 * Extra Enclave token usages to request on top of the one the operation itself needs. The multichain
 * upgrade spends one usage per account. A flow that needs its own usages keeps its own field and adds
 * a term here - there is no shared counter in the global state, otherwise flows would erase each
 * other's requests.
 */
/**
 * Whether the app has to ask for the password at start, App Lock or not: a storage migration that needs the secrets
 * is pending, or the SDK has not told its storage version yet
 */
export function selectIsAuthMigrationPending(global: GlobalState) {
  return selectHasPassword(global) && (global.apiStateVersion ?? 0) < MIN_STORAGE_VERSION_FOR_AUTH_BYPASS;
}
