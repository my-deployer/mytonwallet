import type { IpcRendererEvent } from 'electron';
import { contextBridge, ipcRenderer } from 'electron';

import type { AppLayout } from '../global/types';
import type { ElectronApi, ElectronEvent } from './types';
import { ElectronAction } from './types';

const electronApi: ElectronApi = {
  close: () => ipcRenderer.invoke(ElectronAction.CLOSE),
  minimize: () => ipcRenderer.invoke(ElectronAction.MINIMIZE),
  maximize: () => ipcRenderer.invoke(ElectronAction.MAXIMIZE),
  unmaximize: () => ipcRenderer.invoke(ElectronAction.UNMAXIMIZE),
  getIsMaximized: () => ipcRenderer.invoke(ElectronAction.GET_IS_MAXIMIZED),

  installUpdate: () => ipcRenderer.invoke(ElectronAction.INSTALL_UPDATE),
  handleDoubleClick: () => ipcRenderer.invoke(ElectronAction.HANDLE_DOUBLE_CLICK),
  requestMicrophoneAccess: () => ipcRenderer.invoke(ElectronAction.REQUEST_MICROPHONE_ACCESS),

  toggleDeeplinkHandler: (isEnabled: boolean) => ipcRenderer.invoke(ElectronAction.TOGGLE_DEEPLINK_HANDLER, isEnabled),

  getIsEncryptionSupported: () => ipcRenderer.invoke(ElectronAction.GET_IS_ENCRYPTION_SUPPORTED),
  getIsTouchIdSupported: () => ipcRenderer.invoke(ElectronAction.GET_IS_TOUCH_ID_SUPPORTED),
  encryptPassword: (password: string) => ipcRenderer.invoke(ElectronAction.ENCRYPT_PASSWORD, password),
  decryptPassword: (encrypted: string) => ipcRenderer.invoke(ElectronAction.DECRYPT_PASSWORD, encrypted),
  setBiometricPrompt: (prompt: string) => ipcRenderer.invoke(ElectronAction.SET_BIOMETRIC_PROMPT, prompt),
  getIsKeychainSupported: () => ipcRenderer.invoke(ElectronAction.GET_IS_KEYCHAIN_SUPPORTED),
  keychainStore: (account: string, data: string) => ipcRenderer.invoke(ElectronAction.KEYCHAIN_STORE, account, data),
  keychainRead: (account: string) => ipcRenderer.invoke(ElectronAction.KEYCHAIN_READ, account),
  keychainRemove: (account: string) => ipcRenderer.invoke(ElectronAction.KEYCHAIN_REMOVE, account),

  setIsTrayIconEnabled: (value: boolean) => ipcRenderer.invoke(ElectronAction.SET_IS_TRAY_ICON_ENABLED, value),
  getIsTrayIconEnabled: () => ipcRenderer.invoke(ElectronAction.GET_IS_TRAY_ICON_ENABLED),
  setIsAutoUpdateEnabled: (value: boolean, isAutomatic = false) => (
    ipcRenderer.invoke(ElectronAction.SET_IS_AUTO_UPDATE_ENABLED, value, isAutomatic)
  ),
  getIsAutoUpdateEnabled: () => ipcRenderer.invoke(ElectronAction.GET_IS_AUTO_UPDATE_ENABLED),
  changeAppLayout: (layout: AppLayout) => ipcRenderer.invoke(ElectronAction.CHANGE_APP_LAYOUT, layout),

  restoreStorage: () => ipcRenderer.invoke(ElectronAction.RESTORE_STORAGE),
  getDiskStorageSnapshot: () => ipcRenderer.invoke(ElectronAction.GET_DISK_STORAGE_SNAPSHOT),
  flushStorage: () => ipcRenderer.invoke(ElectronAction.FLUSH_STORAGE),
  getShellLogs: () => ipcRenderer.invoke(ElectronAction.GET_SHELL_LOGS),

  openWalletStorage: () => ipcRenderer.invoke(ElectronAction.OPEN_WALLET_STORAGE),
  readWalletStorage: (area, keys) => ipcRenderer.invoke(ElectronAction.READ_WALLET_STORAGE, area, keys),
  readWalletForCleanup: () => ipcRenderer.invoke(ElectronAction.READ_WALLET_FOR_CLEANUP),
  beginOwnWalletCleanup: (revision) => ipcRenderer.invoke(ElectronAction.BEGIN_OWN_WALLET_CLEANUP, revision),
  endOwnWalletCleanup: (id) => ipcRenderer.invoke(ElectronAction.END_OWN_WALLET_CLEANUP, id),
  writeWalletStorage: (changes) => ipcRenderer.invoke(ElectronAction.WRITE_WALLET_STORAGE, changes),
  confirmWalletStorageReady: () => ipcRenderer.invoke(ElectronAction.CONFIRM_WALLET_STORAGE_READY),
  removeDamagedWalletStorage: (paths) => ipcRenderer.invoke(ElectronAction.REMOVE_DAMAGED_WALLET_STORAGE, paths),
  readOtherProfileStorage: () => ipcRenderer.invoke(ElectronAction.READ_OTHER_PROFILE_STORAGE),
  clearOtherProfileWalletCopy: (hash, revision, exitDeadline) => (
    ipcRenderer.invoke(ElectronAction.CLEAR_OTHER_PROFILE_WALLET_COPY, hash, revision, exitDeadline)
  ),

  openWalletConnectPayCollect: (url, confirmStrings) => ipcRenderer.invoke(
    ElectronAction.OPEN_WALLET_CONNECT_PAY_COLLECT,
    url,
    confirmStrings,
  ),
  closeWalletConnectPayCollect: () => ipcRenderer.invoke(ElectronAction.CLOSE_WALLET_CONNECT_PAY_COLLECT),

  on: (eventName: ElectronEvent, callback) => {
    const subscription = (event: IpcRendererEvent, ...args: any) => callback(...args);

    ipcRenderer.on(eventName, subscription);

    return () => {
      ipcRenderer.removeListener(eventName, subscription);
    };
  },
};

contextBridge.exposeInMainWorld('electron', electronApi);
