const mockHandlers: Record<string, (...args: any[]) => any> = {};
const mockHandle = jest.fn((action: string, handler: (...args: any[]) => any) => {
  mockHandlers[action] = handler;
});
const mockEncryptString = jest.fn((password: string) => Buffer.from(`encrypted:${password}`));
const mockDecryptString = jest.fn((_buffer: Buffer) => 'password');
const mockPromptTouchID = jest.fn((_prompt: string) => Promise.resolve());

jest.mock('electron', () => ({
  ipcMain: {
    handle: (action: string, handler: (...args: any[]) => any) => mockHandle(action, handler),
  },
  safeStorage: {
    decryptString: (buffer: Buffer) => mockDecryptString(buffer),
    encryptString: (password: string) => mockEncryptString(password),
    isEncryptionAvailable: jest.fn(() => true),
  },
  systemPreferences: {
    canPromptTouchID: jest.fn(() => true),
    promptTouchID: (prompt: string) => mockPromptTouchID(prompt),
  },
}));

jest.mock('./ipcSecurity', () => ({
  validateIpcSender: jest.fn(),
}));

const mockKeychain = {
  isAvailable: jest.fn(() => true),
  store: jest.fn(),
  read: jest.fn((_account: string, _reason: string) => Promise.resolve({ status: 'ok', data: Buffer.from('key') })),
  remove: jest.fn(),
};
let mockIsKeychainLoaded = true;

jest.mock('./keychain', () => ({
  getKeychain: () => (mockIsKeychainLoaded ? mockKeychain : undefined),
}));

import { ElectronAction } from './types';

import { NATIVE_BIOMETRICS_PROMPT_KEY } from '../config';
import { validateIpcSender } from './ipcSecurity';
import { setupSecrets } from './secrets';

const validateIpcSenderMock = jest.mocked(validateIpcSender);
const event = {} as any;

describe('secrets', () => {
  beforeEach(() => {
    Object.keys(mockHandlers).forEach((key) => {
      delete mockHandlers[key];
    });
    jest.clearAllMocks();
    mockIsKeychainLoaded = true;
    setupSecrets();
  });

  it('rejects empty passwords before encryption', () => {
    expect(() => mockHandlers[ElectronAction.ENCRYPT_PASSWORD](event, '')).toThrow('Invalid Electron password');

    expect(mockEncryptString).not.toHaveBeenCalled();
  });

  it('validates the sender before encrypting passwords', () => {
    validateIpcSenderMock.mockImplementationOnce(() => {
      throw new Error('Blocked Electron IPC sender');
    });

    expect(() => mockHandlers[ElectronAction.ENCRYPT_PASSWORD](event, 'password')).toThrow(
      'Blocked Electron IPC sender',
    );

    expect(mockEncryptString).not.toHaveBeenCalled();
  });

  it('returns undefined for malformed encrypted passwords before Touch ID', async () => {
    await expect(mockHandlers[ElectronAction.DECRYPT_PASSWORD](event, 'not-base64')).resolves.toBeUndefined();

    expect(mockPromptTouchID).not.toHaveBeenCalled();
    expect(mockDecryptString).not.toHaveBeenCalled();
  });

  it('validates the sender before prompting Touch ID', async () => {
    const encrypted = Buffer.from('encrypted:password').toString('base64');

    validateIpcSenderMock.mockImplementationOnce(() => {
      throw new Error('Blocked Electron IPC sender');
    });

    await expect(mockHandlers[ElectronAction.DECRYPT_PASSWORD](event, encrypted)).rejects.toThrow(
      'Blocked Electron IPC sender',
    );

    expect(mockPromptTouchID).not.toHaveBeenCalled();
    expect(mockDecryptString).not.toHaveBeenCalled();
  });

  it('uses the fallback biometric prompt for invalid prompt input', async () => {
    const encrypted = Buffer.from('encrypted:password').toString('base64');

    await mockHandlers[ElectronAction.SET_BIOMETRIC_PROMPT](event, '');
    await expect(mockHandlers[ElectronAction.DECRYPT_PASSWORD](event, encrypted)).resolves.toBe('password');

    expect(mockPromptTouchID).toHaveBeenCalledWith(NATIVE_BIOMETRICS_PROMPT_KEY);
    expect(mockDecryptString).toHaveBeenCalledWith(expect.any(Buffer));
  });
  describe('keychain', () => {
    const ACCOUNT = 'ab'.repeat(16);

    it('stores the decoded key material under a well-formed account', async () => {
      await mockHandlers[ElectronAction.KEYCHAIN_STORE](event, ACCOUNT, Buffer.from('key').toString('base64'));

      expect(mockKeychain.store).toHaveBeenCalledWith(ACCOUNT, Buffer.from('key'));
    });

    it.each([
      ['an account that is not 32 hex characters', 'availability-probe', Buffer.from('key').toString('base64')],
      ['data that is not base64', 'ab'.repeat(16), 'not base64'],
      ['oversized data', 'ab'.repeat(16), 'A'.repeat(260)],
    ])('refuses to store %s', (_name, account, data) => {
      expect(() => mockHandlers[ElectronAction.KEYCHAIN_STORE](event, account, data))
        .toThrow('Invalid Electron keychain item');
      expect(mockKeychain.store).not.toHaveBeenCalled();
    });

    it('reads with the biometric prompt and returns the key material as base64', async () => {
      await mockHandlers[ElectronAction.SET_BIOMETRIC_PROMPT](event, 'Unlock My Wallet');

      await expect(mockHandlers[ElectronAction.KEYCHAIN_READ](event, ACCOUNT))
        .resolves.toEqual({ status: 'ok', data: Buffer.from('key').toString('base64') });
      expect(mockKeychain.read).toHaveBeenCalledWith(ACCOUNT, 'Unlock My Wallet');
    });

    it('validates the sender before the keychain prompt', async () => {
      validateIpcSenderMock.mockImplementationOnce(() => {
        throw new Error('Blocked Electron IPC sender');
      });

      await expect(mockHandlers[ElectronAction.KEYCHAIN_READ](event, ACCOUNT)).rejects.toThrow(
        'Blocked Electron IPC sender',
      );
      expect(mockKeychain.read).not.toHaveBeenCalled();
    });

    it('answers in a shell that could not load the module', async () => {
      mockIsKeychainLoaded = false;

      expect(mockHandlers[ElectronAction.GET_IS_KEYCHAIN_SUPPORTED](event)).toBe(false);
      await expect(mockHandlers[ElectronAction.KEYCHAIN_READ](event, ACCOUNT))
        .resolves.toEqual({ status: 'unavailable' });
    });
  });
});
