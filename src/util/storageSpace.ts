import { WALLET_STORAGE_FAILURE_MESSAGES } from '../electron/types';

export const STORAGE_SPACE_MESSAGES = {
  storageFull: '$wallet_storage_full',
  storageLow: '$storage_low_space',
} as const;

export const WALLET_FILE_UNAVAILABLE_MESSAGE = '$wallet_file_unavailable';

const FULL_DISK_ERROR = /\b(?:ENOSPC|no space left on device|encountered full disk|FILE_ERROR_NO_SPACE)\b/i;
const QUOTA_EXCEEDED_ERROR = /\bQuotaExceededError\b|\bdatabase or disk is full\b/i;
const WALLET_FILE_FAILURES = [WALLET_STORAGE_FAILURE_MESSAGES.damaged, WALLET_STORAGE_FAILURE_MESSAGES.unavailable];

export function getStorageSpaceFailure(error: unknown): keyof typeof STORAGE_SPACE_MESSAGES | undefined {
  const message = String(error);
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'ENOSPC' || FULL_DISK_ERROR.test(message)) return 'storageLow';

  return QUOTA_EXCEEDED_ERROR.test(message) ? 'storageFull' : undefined;
}

export function checkIsWalletFileFailure(error: unknown) {
  const message = String(error);

  return WALLET_FILE_FAILURES.some((failure) => message.endsWith(failure));
}
