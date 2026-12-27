import type { KeychainReadResult } from '../../electron/types';

import { mockRoundTrip } from '../../../tests/helpers/electronAuth';
import { createMemoryStorage } from '../../../tests/helpers/enclaveStorage';

import ElectronAuth from './ElectronAuth';

function mockElectron(api: Partial<NonNullable<typeof window.electron>>) {
  window.electron = api as NonNullable<typeof window.electron>;
}

describe('ElectronAuth', () => {
  afterEach(() => {
    window.electron = undefined;
  });

  it('sets up without a presence probe where Touch ID answers the prompt', async () => {
    const { encryptPassword, decryptPassword } = mockRoundTrip();
    mockElectron({
      getIsTouchIdSupported: () => Promise.resolve(true),
      encryptPassword,
      decryptPassword,
    });

    const { session, entries } = await new ElectronAuth(createMemoryStorage()).setup();

    expect(session.token).toMatch(/^biometric:/);
    expect(encryptPassword).toHaveBeenCalledTimes(1);
    expect(decryptPassword).not.toHaveBeenCalled();
    expect(entries).toContainEqual(['ElectronAuth:encryptedKeyMaterial', expect.any(String)]);
  });

  it('sets up on Macs without Touch ID after the presence probe passes', async () => {
    const { encryptPassword, decryptPassword } = mockRoundTrip();
    mockElectron({
      getIsEncryptionSupported: () => Promise.resolve(true),
      getIsTouchIdSupported: () => Promise.resolve(false),
      encryptPassword,
      decryptPassword,
    });

    const { session, entries } = await new ElectronAuth(createMemoryStorage()).setup();

    expect(session.token).toMatch(/^biometric:/);
    expect(decryptPassword).toHaveBeenCalledTimes(1);
    expect(entries).toContainEqual(['ElectronAuth:encryptedKeyMaterial', expect.any(String)]);
  });

  it('sets up in shells exposing only `getIsTouchIdSupported` on Macs without Touch ID', async () => {
    const { encryptPassword, decryptPassword } = mockRoundTrip();
    mockElectron({
      getIsTouchIdSupported: () => Promise.resolve(false),
      encryptPassword,
      decryptPassword,
    });

    const { session } = await new ElectronAuth(createMemoryStorage()).setup();

    expect(session.token).toMatch(/^biometric:/);
    expect(encryptPassword).toHaveBeenCalledTimes(1);
    expect(decryptPassword).toHaveBeenCalledTimes(1);
  });

  it('refuses to set up when the presence probe fails', async () => {
    const { encryptPassword } = mockRoundTrip();
    mockElectron({
      getIsTouchIdSupported: () => Promise.resolve(false),
      encryptPassword,
      decryptPassword: () => Promise.resolve(undefined),
    });

    await expect(new ElectronAuth(createMemoryStorage()).setup())
      .rejects.toThrow('Biometric setup failed.');
  });

  it('refuses to set up when the shell reports encryption unavailable', async () => {
    mockElectron({
      getIsEncryptionSupported: () => Promise.resolve(false),
      getIsTouchIdSupported: () => Promise.resolve(false),
      encryptPassword: () => Promise.reject(new Error('must not be called')),
      decryptPassword: () => Promise.reject(new Error('must not be called')),
    });

    await expect(new ElectronAuth(createMemoryStorage()).setup())
      .rejects.toThrow('ElectronAuth: encryption is not supported');
  });

  it('refuses to set up when the shell exposes no `encryptPassword`', async () => {
    mockElectron({
      getIsTouchIdSupported: () => Promise.resolve(true),
    });

    await expect(new ElectronAuth(createMemoryStorage()).setup())
      .rejects.toThrow('ElectronAuth: encryption is not supported');
  });

  const storedKeyMaterial = `encrypted:${Buffer.alloc(32).toString('base64')}`;

  it('authorizes with the decrypted key material', async () => {
    const { decryptPassword } = mockRoundTrip();
    mockElectron({ decryptPassword });

    const storage = createMemoryStorage();
    await storage.setItem('ElectronAuth:encryptedKeyMaterial', storedKeyMaterial);
    const session = await new ElectronAuth(storage).authorize();

    expect(session.token).toMatch(/^biometric:/);
    expect(decryptPassword).toHaveBeenCalledWith(storedKeyMaterial);
  });

  it('reports an unconfirmed presence prompt instead of crashing', async () => {
    mockElectron({
      decryptPassword: () => Promise.resolve(undefined),
    });

    const storage = createMemoryStorage();
    await storage.setItem('ElectronAuth:encryptedKeyMaterial', storedKeyMaterial);

    await expect(new ElectronAuth(storage).authorize())
      .rejects.toThrow('ElectronAuth: user presence was not confirmed');
  });

  it('reports missing key material instead of decrypting nothing', async () => {
    const { decryptPassword } = mockRoundTrip();
    mockElectron({ decryptPassword });

    await expect(new ElectronAuth(createMemoryStorage()).authorize())
      .rejects.toMatchObject({ code: 'auth_not_configured', message: 'ElectronAuth: no key material is stored' });
    expect(decryptPassword).not.toHaveBeenCalled();
  });

  describe('in the keychain', () => {
    const KEY_MATERIAL = Buffer.alloc(32, 7).toString('base64');
    const ACCOUNT = 'ab'.repeat(16);

    function mockKeychain(readResult: KeychainReadResult) {
      const keychain = {
        getIsKeychainSupported: () => Promise.resolve(true),
        keychainStore: jest.fn((_account: string, _data: string) => Promise.resolve()),
        keychainRead: jest.fn(() => Promise.resolve(readResult)),
        keychainRemove: jest.fn(() => Promise.resolve()),
      };
      mockElectron({ getIsTouchIdSupported: () => Promise.resolve(false), ...keychain });

      return keychain;
    }

    it('removes the item when the presence probe fails on a Mac without Touch ID', async () => {
      const keychain = mockKeychain({ status: 'failed' });

      await expect(new ElectronAuth(createMemoryStorage()).setup(undefined, false, 1, true))
        .rejects.toThrow('Biometric setup failed.');
      expect(keychain.keychainRemove).toHaveBeenCalledWith(keychain.keychainStore.mock.calls[0][0]);
    });

    it('reads the key material through the keychain prompt', async () => {
      const keychain = mockKeychain({ status: 'ok', data: KEY_MATERIAL });

      const storage = createMemoryStorage();
      await storage.setItem('ElectronAuth:keychainAccount', ACCOUNT);
      const session = await new ElectronAuth(storage).authorize();

      expect(session.token).toMatch(/^biometric:/);
      expect(keychain.keychainRead).toHaveBeenCalledWith(ACCOUNT);
    });

    it('reports a cancelled keychain prompt as unconfirmed presence', async () => {
      mockKeychain({ status: 'cancelled' });

      const storage = createMemoryStorage();
      await storage.setItem('ElectronAuth:keychainAccount', ACCOUNT);

      await expect(new ElectronAuth(storage).authorize())
        .rejects.toThrow('ElectronAuth: user presence was not confirmed (cancelled)');
    });

    it('reports a vanished item as missing key material', async () => {
      mockKeychain({ status: 'missing' });

      const storage = createMemoryStorage();
      await storage.setItem('ElectronAuth:keychainAccount', ACCOUNT);

      await expect(new ElectronAuth(storage).authorize()).rejects.toMatchObject({ code: 'auth_not_configured' });
    });

    it('refuses to unlock in a shell without the keychain module', async () => {
      const { decryptPassword } = mockRoundTrip();
      mockElectron({ decryptPassword });

      const storage = createMemoryStorage();
      await storage.setItem('ElectronAuth:keychainAccount', ACCOUNT);

      await expect(new ElectronAuth(storage).authorize())
        .rejects.toThrow('ElectronAuth: the keychain is not supported');
    });

    it('unlocks with a blob left next to an item', async () => {
      const keychain = mockKeychain({ status: 'ok', data: KEY_MATERIAL });
      const { decryptPassword } = mockRoundTrip();
      mockElectron({ ...keychain, decryptPassword });

      const storage = createMemoryStorage();
      await storage.setItem('ElectronAuth:keychainAccount', ACCOUNT);
      await storage.setItem('ElectronAuth:encryptedKeyMaterial', `encrypted:${KEY_MATERIAL}`);
      await new ElectronAuth(storage).authorize();

      expect(decryptPassword).toHaveBeenCalledTimes(1);
      expect(keychain.keychainRead).not.toHaveBeenCalled();
    });

    it('moves the key material once when two unlocks read the same blob', async () => {
      const keychain = mockKeychain({ status: 'ok', data: KEY_MATERIAL });
      const { decryptPassword } = mockRoundTrip();
      mockElectron({ ...keychain, decryptPassword });

      const storage = createMemoryStorage();
      await storage.setItem('ElectronAuth:encryptedKeyMaterial', `encrypted:${KEY_MATERIAL}`);
      const auth = new ElectronAuth(storage);
      await Promise.all([auth.authorize(false, undefined, 1, true), auth.authorize(false, undefined, 1, true)]);

      expect(keychain.keychainStore).toHaveBeenCalledTimes(1);
      expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeUndefined();
    });

    it('unlocks and keeps the blob when the shell fails to report the keychain', async () => {
      const keychain = mockKeychain({ status: 'ok', data: KEY_MATERIAL });
      const { decryptPassword } = mockRoundTrip();
      mockElectron({
        ...keychain, getIsKeychainSupported: () => Promise.reject(new Error('IPC failed')), decryptPassword,
      });

      const storage = createMemoryStorage();
      await storage.setItem('ElectronAuth:encryptedKeyMaterial', `encrypted:${KEY_MATERIAL}`);
      const session = await new ElectronAuth(storage).authorize(false, undefined, 1, true);

      expect(session.token).toMatch(/^biometric:/);
      expect(keychain.keychainStore).not.toHaveBeenCalled();
      expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBe(`encrypted:${KEY_MATERIAL}`);
    });

    it('unlocks with the new blob after a setup without a passcode replaces the item', async () => {
      const keychain = mockKeychain({ status: 'ok', data: KEY_MATERIAL });
      const { encryptPassword, decryptPassword } = mockRoundTrip();
      mockElectron({
        ...keychain, getIsTouchIdSupported: () => Promise.resolve(true), encryptPassword, decryptPassword,
      });

      const storage = createMemoryStorage();
      await storage.setItem('ElectronAuth:keychainAccount', ACCOUNT);
      const auth = new ElectronAuth(storage);
      await storage.setItems((await auth.setup()).entries);
      await auth.authorize();

      expect(decryptPassword).toHaveBeenCalledTimes(1);
      expect(keychain.keychainRead).not.toHaveBeenCalled();
      expect(await storage.getItem('ElectronAuth:keychainAccount')).toBeUndefined();
    });

    it('removes the item with the auth', async () => {
      const keychain = mockKeychain({ status: 'ok', data: KEY_MATERIAL });

      await new ElectronAuth(createMemoryStorage()).destroy({ 'ElectronAuth:keychainAccount': ACCOUNT });

      expect(keychain.keychainRemove).toHaveBeenCalledWith(ACCOUNT);
    });
  });
});
