import type { AppLayout } from '../global/types';
import type { Log } from '../util/logs';

export enum ElectronEvent {
  DEEPLINK = 'deeplink',
  UPDATE_ERROR = 'update-error',
  UPDATE_DOWNLOADED = 'update-downloaded',
}

export enum ElectronAction {
  CLOSE = 'close',
  MINIMIZE = 'minimize',
  MAXIMIZE = 'maximize',
  UNMAXIMIZE = 'unmaximize',
  GET_IS_MAXIMIZED = 'get-is-maximized',

  INSTALL_UPDATE = 'install-update',
  HANDLE_DOUBLE_CLICK = 'handle-double-click',
  REQUEST_MICROPHONE_ACCESS = 'request-microphone-access',

  TOGGLE_DEEPLINK_HANDLER = 'toggle-deeplink-handler',

  GET_IS_ENCRYPTION_SUPPORTED = 'get-is-encryption-supported',
  GET_IS_TOUCH_ID_SUPPORTED = 'get-is-touch-id-supported',
  ENCRYPT_PASSWORD = 'encrypt-password',
  DECRYPT_PASSWORD = 'decrypt-password',
  SET_BIOMETRIC_PROMPT = 'set-biometric-prompt',
  GET_IS_KEYCHAIN_SUPPORTED = 'get-is-keychain-supported',
  KEYCHAIN_STORE = 'keychain-store',
  KEYCHAIN_READ = 'keychain-read',
  KEYCHAIN_REMOVE = 'keychain-remove',

  SET_IS_TRAY_ICON_ENABLED = 'set-is-tray-icon-enabled',
  GET_IS_TRAY_ICON_ENABLED = 'get-is-tray-icon-enabled',
  SET_IS_AUTO_UPDATE_ENABLED = 'set-is-auto-update-enabled',
  GET_IS_AUTO_UPDATE_ENABLED = 'get-is-auto-update-enabled',
  CHANGE_APP_LAYOUT = 'change-app-layout',

  RESTORE_STORAGE = 'restore-storage',
  GET_DISK_STORAGE_SNAPSHOT = 'get-disk-storage-snapshot',
  FLUSH_STORAGE = 'flush-storage',
  GET_SHELL_LOGS = 'get-shell-logs',

  OPEN_WALLET_STORAGE = 'open-wallet-storage',
  READ_WALLET_STORAGE = 'read-wallet-storage',
  READ_WALLET_FOR_CLEANUP = 'read-wallet-for-cleanup',
  BEGIN_OWN_WALLET_CLEANUP = 'begin-own-wallet-cleanup',
  END_OWN_WALLET_CLEANUP = 'end-own-wallet-cleanup',
  WRITE_WALLET_STORAGE = 'write-wallet-storage',
  CONFIRM_WALLET_STORAGE_READY = 'confirm-wallet-storage-ready',
  REMOVE_DAMAGED_WALLET_STORAGE = 'remove-damaged-wallet-storage',
  READ_OTHER_PROFILE_STORAGE = 'read-other-profile-storage',
  CLEAR_OTHER_PROFILE_WALLET_COPY = 'clear-other-profile-wallet-copy',

  OPEN_WALLET_CONNECT_PAY_COLLECT = 'open-wallet-connect-pay-collect',
  CLOSE_WALLET_CONNECT_PAY_COLLECT = 'close-wallet-connect-pay-collect',
}

export interface StorageDirSnapshot {
  name: string;
  error?: string;
  isTruncated?: true;
  createdAt?: string;
  fileCount: number;
  bytes: number;
  files: { name: string; bytes: number; modifiedAt: string }[];
  log?: LogExcerpt;
  previousLog?: LogExcerpt;
}

export interface LogExcerpt {
  head: string[];
  tail: string[];
}

export interface DiskStorageSnapshot {
  isTruncated?: true;
  indexedDb: StorageDirSnapshot[];
  indexedDbDirCount: number;
  indexedDbError?: string;
  localStorage?: StorageDirSnapshot;
  localStorageError?: string;
}

// The page finds these texts in the errors that come through IPC. Shells and bundles of different versions share them,
// so they must not change.
export const WALLET_STORAGE_FAILURE_MESSAGES = {
  updateRequired: 'WalletStorage: the file has a newer format',
  unavailable: 'WalletStorage: unavailable',
  damaged: 'WalletStorage: damaged',
} as const;

export type WalletStorageFailure = keyof typeof WALLET_STORAGE_FAILURE_MESSAGES;

export const WALLET_STORAGE_AREAS = ['enclave', 'sdk', 'walletConnect', 'local'] as const;

export type WalletStorageArea = typeof WALLET_STORAGE_AREAS[number];

export type ClearableWalletStorageArea = Exclude<WalletStorageArea, 'local'>;

export const LEGACY_WALLET_SDK_KEYS = ['addresses', 'publicKeys', 'mnemonicsEncrypted', 'mnemonicEncrypted', 'address',
  'words', 'publicKey'];
// The `sdk` keys that hold a wallet. Before the Enclave took the secrets over, these held their ciphertexts as well.
export const WALLET_SDK_KEYS = new Set(['accounts', ...LEGACY_WALLET_SDK_KEYS]);

export type WalletStorageOpening =
  | {
    status: 'ready';
    migration?: string;
    damagedCopyPaths?: string[];
    hasSwitchFailed?: true;
    isProfileSwitchDue?: true;
  }
  | { status: 'updateRequired' }
  | { status: 'unavailable' };

export interface WalletStorageChanges {
  clear?: ClearableWalletStorageArea[];
  set?: Partial<Record<WalletStorageArea, Record<string, string | null>>>;
  migration?: string;
}

export interface OtherProfileSnapshot {
  origin: string;
  sdk: Record<string, string>;
  enclave: Record<string, string>;
  local: Record<string, string>;
  lostKeys: { sdk: string[]; enclave: string[] };
}

export type OtherProfileStorage =
  | { status: 'found'; snapshot: OtherProfileSnapshot; hash: string }
  | { status: 'empty' }
  | { status: 'unreadable' };

export interface KeychainReadResult {
  status: 'ok' | 'missing' | 'cancelled' | 'failed' | 'unavailable' | 'error';
  // Base64, present when `status` is `ok`
  data?: string;
}

export interface ElectronApi {
  close: VoidFunction;
  minimize: VoidFunction;
  maximize: VoidFunction;
  unmaximize: VoidFunction;
  getIsMaximized: () => Promise<boolean>;

  installUpdate: () => Promise<void>;
  handleDoubleClick: () => Promise<void>;
  requestMicrophoneAccess: () => Promise<boolean>;

  toggleDeeplinkHandler: (isEnabled: boolean) => Promise<void>;

  getIsEncryptionSupported: () => Promise<boolean>;
  getIsTouchIdSupported: () => Promise<boolean>;
  encryptPassword: (password: string) => Promise<string>;
  decryptPassword: (encrypted: string) => Promise<string | undefined>;
  setBiometricPrompt: (prompt: string) => Promise<void>;
  getIsKeychainSupported: () => Promise<boolean>;
  keychainStore: (account: string, data: string) => Promise<void>;
  keychainRead: (account: string) => Promise<KeychainReadResult>;
  keychainRemove: (account: string) => Promise<void>;

  setIsTrayIconEnabled: (value: boolean) => Promise<void>;
  getIsTrayIconEnabled: () => Promise<boolean>;
  // `false` when the setting stays as it was; older shells answer nothing
  setIsAutoUpdateEnabled: (value: boolean, isAutomatic?: boolean) => Promise<boolean | void>;
  getIsAutoUpdateEnabled: () => Promise<boolean>;
  changeAppLayout: (layout: AppLayout) => Promise<void>;

  restoreStorage: () => Promise<void>;
  getDiskStorageSnapshot: () => Promise<DiskStorageSnapshot | { error: string }>;
  flushStorage: () => Promise<void>;
  getShellLogs: () => Promise<Log[]>;

  openWalletStorage: () => Promise<WalletStorageOpening>;
  readWalletStorage: (area: WalletStorageArea, keys?: string[]) => Promise<Record<string, string>>;
  readWalletForCleanup: () => Promise<{
    sdk: Record<string, string>;
    enclave: Record<string, string>;
    revision: number;
  }>;
  beginOwnWalletCleanup: (revision: number) => Promise<{ id: number; timeoutMs: number } | undefined>;
  endOwnWalletCleanup: (id: number) => Promise<void>;
  writeWalletStorage: (changes: WalletStorageChanges) => Promise<void>;
  confirmWalletStorageReady: () => Promise<void>;
  removeDamagedWalletStorage: (paths: string[]) => Promise<void>;
  readOtherProfileStorage: () => Promise<OtherProfileStorage>;
  clearOtherProfileWalletCopy: (hash: string, revision: number, exitDeadline?: number) => Promise<boolean>;

  openWalletConnectPayCollect: (
    url: string,
    confirmStrings: { message: string; continueText: string; cancelText: string },
  ) => Promise<void>;
  closeWalletConnectPayCollect: () => Promise<void>;

  on: (eventName: ElectronEvent, callback: any) => VoidFunction;
}

/**
 * The API as the web bundle sees it. The desktop shell carries its own preload script and updates on its own
 * schedule, so the bundle regularly runs inside a shell older than itself and any method may be missing. Optional
 * members make the compiler demand a runtime check at every call site, and every caller must degrade gracefully
 * when the method turns out to be absent.
 */
export type RemoteElectronApi = {
  [K in keyof ElectronApi]?: ElectronApi[K];
};

declare global {
  interface Window {
    electron?: RemoteElectronApi;
  }
}
