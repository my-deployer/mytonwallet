import { ipcMain, safeStorage, systemPreferences } from 'electron';

import type { KeychainReadResult } from './types';
import { ElectronAction } from './types';

import { NATIVE_BIOMETRICS_PROMPT_KEY } from '../config';
import { validateIpcSender } from './ipcSecurity';
import { getKeychain } from './keychain';

const MAX_ENCRYPTED_PASSWORD_LENGTH = 8192;
const MAX_BIOMETRIC_PROMPT_LENGTH = 256;
const MAX_KEYCHAIN_DATA_LENGTH = 256;
const BASE64_REGEXP = /^[A-Za-z0-9+/]+={0,2}$/;
const KEYCHAIN_ACCOUNT_REGEXP = /^[0-9a-f]{32}$/;

let biometricPrompt = NATIVE_BIOMETRICS_PROMPT_KEY;

export function setupSecrets() {
  ipcMain.handle(ElectronAction.GET_IS_ENCRYPTION_SUPPORTED, (event) => {
    validateIpcSender(event);

    return safeStorage.isEncryptionAvailable();
  });
  ipcMain.handle(ElectronAction.GET_IS_TOUCH_ID_SUPPORTED, (event) => {
    validateIpcSender(event);

    return safeStorage.isEncryptionAvailable() && systemPreferences.canPromptTouchID();
  });
  ipcMain.handle(ElectronAction.ENCRYPT_PASSWORD, (event, password: unknown) => {
    validateIpcSender(event);

    if (typeof password !== 'string' || !password) {
      throw new Error('Invalid Electron password');
    }

    return safeStorage.encryptString(password).toString('base64');
  });
  ipcMain.handle(ElectronAction.DECRYPT_PASSWORD, async (event, encrypted: unknown) => {
    validateIpcSender(event);

    if (!checkIsEncryptedPasswordValid(encrypted)) {
      return undefined;
    }

    try {
      await systemPreferences.promptTouchID(biometricPrompt);
      return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    } catch (err) {
      return undefined;
    }
  });
  ipcMain.handle(ElectronAction.SET_BIOMETRIC_PROMPT, (event, prompt: unknown) => {
    validateIpcSender(event);

    biometricPrompt = checkIsBiometricPromptValid(prompt) ? prompt : NATIVE_BIOMETRICS_PROMPT_KEY;
  });
  ipcMain.handle(ElectronAction.GET_IS_KEYCHAIN_SUPPORTED, (event) => {
    validateIpcSender(event);

    return Boolean(getKeychain());
  });
  ipcMain.handle(ElectronAction.KEYCHAIN_STORE, (event, account: unknown, data: unknown) => {
    validateIpcSender(event);

    const keychain = getKeychain();
    if (!keychain || !checkIsKeychainAccountValid(account) || !checkIsBase64Valid(data, MAX_KEYCHAIN_DATA_LENGTH)) {
      throw new Error('Invalid Electron keychain item');
    }

    keychain.store(account, Buffer.from(data, 'base64'));
  });
  ipcMain.handle(ElectronAction.KEYCHAIN_READ, async (event, account: unknown): Promise<KeychainReadResult> => {
    validateIpcSender(event);

    const keychain = getKeychain();
    if (!keychain) {
      return { status: 'unavailable' };
    }
    if (!checkIsKeychainAccountValid(account)) {
      return { status: 'error' };
    }

    try {
      const { status, data } = await keychain.read(account, biometricPrompt);

      return status === 'ok' && data ? { status, data: data.toString('base64') } : { status };
    } catch (err) {
      return { status: 'error' };
    }
  });
  ipcMain.handle(ElectronAction.KEYCHAIN_REMOVE, (event, account: unknown) => {
    validateIpcSender(event);

    const keychain = getKeychain();
    if (!keychain || !checkIsKeychainAccountValid(account)) {
      throw new Error('Invalid Electron keychain item');
    }

    keychain.remove(account);
  });
}

function checkIsEncryptedPasswordValid(encrypted: unknown): encrypted is string {
  return checkIsBase64Valid(encrypted, MAX_ENCRYPTED_PASSWORD_LENGTH);
}

function checkIsBase64Valid(value: unknown, maxLength: number): value is string {
  if (typeof value !== 'string' || !value || value.length > maxLength || value.length % 4 !== 0) {
    return false;
  }

  return BASE64_REGEXP.test(value);
}

function checkIsKeychainAccountValid(account: unknown): account is string {
  return typeof account === 'string' && KEYCHAIN_ACCOUNT_REGEXP.test(account);
}

function checkIsBiometricPromptValid(prompt: unknown): prompt is string {
  return typeof prompt === 'string' && Boolean(prompt) && prompt.length <= MAX_BIOMETRIC_PROMPT_LENGTH;
}
