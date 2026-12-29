import type { AuthType } from '../global/types';
import type { SimpleStorage, StorageKey } from './types';

import { SECRET_STORAGE_KEY_PREFIX } from './config';
import { hexFromByteArray } from '../util/casting';
import Deferred from '../util/Deferred';
import { randomBytes } from '../util/random';
import { pause } from '../util/schedulers';
import { mockRoundTrip } from '../../tests/helpers/electronAuth';
import { createMemoryStorage } from '../../tests/helpers/enclaveStorage';
import { mockExclusiveWebLocks } from '../../tests/helpers/webLocks';

const PASSCODE = '123456';
const NEW_PASSCODE = '654321';
const CONCURRENT_PASSCODE = '111111';
const WRONG_PASSCODE = '000000';
const ACCOUNT_ID = '0-mainnet';
const SECRET = 'angry calm sad';
const WRITE_ERROR = new Error('QuotaExceededError');
const CLEAR_ERROR = new Error('UnknownError');
const LOCAL_STORAGE_ERROR = new Error('SecurityError');
const PROMPT_CANCEL_ERROR = new Error('NotAllowedError');
const PRF_OUTPUT_BYTES = 32;
const PASSCODE_KEYS: StorageKey[] = [
  'encryptedMasterKey:auth-passcode', 'PasscodeAuth:salt', 'PasscodeAuth:verifierSalt', 'PasscodeAuth:verifier',
];
const ELECTRON_BIOMETRIC_KEYS: StorageKey[] = [
  'encryptedMasterKey:auth-biometric', 'ElectronAuth:encryptedKeyMaterial',
];
const WEBAUTHN_PARAMS_KEY: StorageKey = 'WebAuthnAuth:credentialParams';

let mockTelegramToken = '';

jest.mock('./auth/telegram', () => ({
  setBiometricCredentials: (token: string) => {
    mockTelegramToken = token;
    return Promise.resolve();
  },
  verifyIdentity: jest.fn(() => Promise.resolve({ success: true, token: mockTelegramToken })),
  clearBiometricCredentials: jest.fn(() => Promise.reject(new Error('Failed to clear the biometric token'))),
}));

type Enclave = Awaited<ReturnType<typeof loadEnclave>>;

/**
 * Wraps a storage so that reads of one key park until released. Two callers awaiting the same read
 * are interleaved on purpose here, which is what a race in production does by accident.
 */
function createHeldStorage(storage: SimpleStorage, heldKey: StorageKey) {
  const parked: NoneToVoidFunction[] = [];
  let isHolding = true;

  return {
    storage: {
      ...storage,
      getItem: (name: StorageKey) => (isHolding && name === heldKey
        ? new Promise<void>((resolve) => { parked.push(resolve); }).then(() => storage.getItem(name))
        : storage.getItem(name)),
    } satisfies SimpleStorage,
    waitForCalls: async (count: number) => {
      while (parked.length < count) {
        await new Promise(setImmediate);
      }
    },
    release: () => parked.shift()!(),
    passThrough: () => { isHolding = false; },
  };
}

function createStorageFailingOnce(storage: SimpleStorage, failingKey: StorageKey): SimpleStorage {
  let hasFailed = false;

  function failWrite(names: StorageKey[]) {
    if (hasFailed || !names.includes(failingKey)) return undefined;

    hasFailed = true;
    return Promise.reject(WRITE_ERROR);
  }

  return {
    ...storage,
    setItem: (name, value) => failWrite([name]) ?? storage.setItem(name, value),
    setItems: (entries) => failWrite(entries.map(([name]) => name)) ?? storage.setItems(entries),
    removeItem: (name) => failWrite([name]) ?? storage.removeItem(name),
  };
}

function createParkedWriteStorage(storage: SimpleStorage) {
  const started = new Deferred();
  const write = new Deferred();

  return {
    storage: {
      ...storage,
      setItems: async (entries) => {
        started.resolve();
        await write.promise;
        await storage.setItems(entries);
      },
    } satisfies SimpleStorage,
    waitForWrite: () => started.promise,
    release: () => write.resolve(),
  };
}

function mockElectronBiometrics() {
  const electron: Partial<NonNullable<typeof window.electron>> = {
    getIsTouchIdSupported: () => Promise.resolve(true),
    ...mockRoundTrip(),
  };
  window.electron = electron as NonNullable<typeof window.electron>;
}

// Gives the PRF output only in an assertion, so every setup asks for a second prompt
function mockWebAuthnAuthenticator() {
  const prfOutputs = new Map<string, Uint8Array>();
  const getAssertion = jest.fn(({ publicKey }: CredentialRequestOptions) => {
    const credentialId = hexFromByteArray(publicKey!.allowCredentials![0].id as Uint8Array);

    return Promise.resolve({
      response: {},
      getClientExtensionResults: () => ({ prf: { results: { first: prfOutputs.get(credentialId) } } }),
    });
  });

  Object.defineProperty(navigator, 'credentials', {
    configurable: true,
    value: {
      create: () => {
        const credentialId = Uint8Array.of(prfOutputs.size + 1);
        prfOutputs.set(hexFromByteArray(credentialId), randomBytes(PRF_OUTPUT_BYTES));

        return Promise.resolve({
          rawId: credentialId.buffer,
          response: {},
          getClientExtensionResults: () => ({ prf: { enabled: true } }),
        });
      },
      get: getAssertion,
    },
  });

  return {
    cancelNextPrompt: () => getAssertion.mockRejectedValueOnce(PROMPT_CANCEL_ERROR),
  };
}

async function loadWebAuthnEnclave(storage: SimpleStorage) {
  const enclave = await loadEnclave(storage);
  const { default: WebAuthnAuth } = await import('./auth/WebAuthnAuth');
  await enclave.setupBiometricAuthClass(WebAuthnAuth);

  return enclave;
}

async function loadTelegramEnclave(storage: SimpleStorage) {
  const enclave = await loadEnclave(storage);
  const { default: TelegramAuth } = await import('./auth/TelegramAuth');
  await enclave.setupBiometricAuthClass(TelegramAuth);

  return enclave;
}

async function createWallet(storage: SimpleStorage) {
  const enclave = await loadEnclave(storage);
  const { token } = await enclave.setupAuth('passcode', PASSCODE);
  await enclave.importSecret(ACCOUNT_ID, SECRET, token);

  return enclave;
}

// The enclave keeps `auths` and `storage` in module scope, so every test needs its own module instance
async function loadEnclave(storage: SimpleStorage) {
  jest.resetModules();
  const enclave = await import('./enclave');
  const { default: ElectronAuth } = await import('./auth/ElectronAuth');
  await enclave.setupStorage(storage);
  await enclave.setupBiometricAuthClass(ElectronAuth);

  return enclave;
}

async function enableBiometrics(enclave: Enclave) {
  const { token } = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
  return enclave.migrateAuth(token, 'biometric', undefined, false);
}

async function readSecret(enclave: Enclave, authType: AuthType, passcode?: string) {
  const { token } = await enclave.authorizeOrThrow(authType, false, passcode);
  return enclave.exportSecret(ACCOUNT_ID, token);
}

// The fifth wrong passcode in a row starts the first wait
async function failUntilCooldown(enclave: Enclave) {
  for (let i = 0; i < 4; i++) {
    await expect(enclave.authorizeOrThrow('passcode', false, WRONG_PASSCODE))
      .rejects.toMatchObject({ code: 'wrong_passcode' });
  }

  await expect(enclave.authorizeOrThrow('passcode', false, WRONG_PASSCODE))
    .rejects.toMatchObject({ code: 'passcode_cooldown' });
}

describe('enclave', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
    window.electron = undefined;
    // @ts-expect-error The property is restored by deletion, since it was defined on the instance
    delete navigator.credentials;
  });

  it.each(PASSCODE_KEYS)(
    'keeps the previous passcode after a failed write of %s and takes the new one on retry',
    async (failingKey) => {
      const storage = createMemoryStorage();
      await createWallet(storage);

      const failingEnclave = await loadEnclave(createStorageFailingOnce(storage, failingKey));
      const current = await failingEnclave.authorizeOrThrow('passcode', false, PASSCODE);
      await expect(failingEnclave.migrateAuth(current.token, 'passcode', NEW_PASSCODE, true))
        .rejects.toThrow(WRITE_ERROR);

      const reopened = await loadEnclave(storage);
      await expect(readSecret(reopened, 'passcode', PASSCODE)).resolves.toBe(SECRET);

      const retry = await reopened.authorizeOrThrow('passcode', false, PASSCODE);
      await reopened.migrateAuth(retry.token, 'passcode', NEW_PASSCODE, true);
      await expect(readSecret(reopened, 'passcode', NEW_PASSCODE)).resolves.toBe(SECRET);
    },
  );

  it.each([...ELECTRON_BIOMETRIC_KEYS, ...PASSCODE_KEYS])(
    'keeps the passcode after a failed write of %s while replacing it with biometrics',
    async (failingKey) => {
      mockElectronBiometrics();
      const storage = createMemoryStorage();
      await createWallet(storage);

      const failingEnclave = await loadEnclave(createStorageFailingOnce(storage, failingKey));
      const current = await failingEnclave.authorizeOrThrow('passcode', false, PASSCODE);
      await expect(failingEnclave.migrateAuth(current.token, 'biometric', undefined, true))
        .rejects.toThrow(WRITE_ERROR);

      const reopened = await loadEnclave(storage);
      await expect(readSecret(reopened, 'passcode', PASSCODE)).resolves.toBe(SECRET);

      const retry = await reopened.authorizeOrThrow('passcode', false, PASSCODE);
      await reopened.migrateAuth(retry.token, 'biometric', undefined, true);
      await expect(readSecret(reopened, 'biometric')).resolves.toBe(SECRET);
      await expect(reopened.isAuthProvisioned('passcode')).resolves.toBe(false);
    },
  );

  it.each(ELECTRON_BIOMETRIC_KEYS)(
    'keeps biometrics usable after a failed write of %s while removing them',
    async (failingKey) => {
      mockElectronBiometrics();
      const storage = createMemoryStorage();
      await enableBiometrics(await createWallet(storage));

      const failingEnclave = await loadEnclave(createStorageFailingOnce(storage, failingKey));
      await failingEnclave.setAuths(['passcode', 'biometric']);
      const session = await failingEnclave.authorizeOrThrow('passcode', false, PASSCODE);
      await expect(failingEnclave.removeAuth('biometric', session.token)).rejects.toThrow(WRITE_ERROR);

      const reopened = await loadEnclave(storage);
      await expect(readSecret(reopened, 'biometric')).resolves.toBe(SECRET);
      await expect(readSecret(reopened, 'passcode', PASSCODE)).resolves.toBe(SECRET);

      const retry = await reopened.authorizeOrThrow('passcode', false, PASSCODE);
      await reopened.removeAuth('biometric', retry.token);
      await expect(reopened.isAuthProvisioned('biometric')).resolves.toBe(false);
      await expect(readSecret(reopened, 'passcode', PASSCODE)).resolves.toBe(SECRET);
    },
  );

  it('keeps WebAuthn biometrics when the user cancels the second prompt of a new setup over them', async () => {
    const authenticator = mockWebAuthnAuthenticator();
    const storage = createMemoryStorage();
    await createWallet(storage);
    const enclave = await loadWebAuthnEnclave(storage);
    await enableBiometrics(enclave);
    const credentialParams = await storage.getItem(WEBAUTHN_PARAMS_KEY);

    authenticator.cancelNextPrompt();
    await expect(enableBiometrics(enclave)).rejects.toThrow(PROMPT_CANCEL_ERROR);

    const reopened = await loadWebAuthnEnclave(storage);
    await expect(readSecret(reopened, 'biometric')).resolves.toBe(SECRET);
    await expect(storage.getItem(WEBAUTHN_PARAMS_KEY)).resolves.toBe(credentialParams);
  });

  it('keeps WebAuthn biometrics after a failed write of a new setup over them', async () => {
    mockWebAuthnAuthenticator();
    const storage = createMemoryStorage();
    await createWallet(storage);
    await enableBiometrics(await loadWebAuthnEnclave(storage));
    const credentialParams = await storage.getItem(WEBAUTHN_PARAMS_KEY);

    const failingStorage = createStorageFailingOnce(storage, 'encryptedMasterKey:auth-biometric');
    await expect(enableBiometrics(await loadWebAuthnEnclave(failingStorage))).rejects.toThrow(WRITE_ERROR);

    const reopened = await loadWebAuthnEnclave(storage);
    await expect(readSecret(reopened, 'biometric')).resolves.toBe(SECRET);
    await expect(storage.getItem(WEBAUTHN_PARAMS_KEY)).resolves.toBe(credentialParams);
  });

  it('removes biometrics whose Telegram token cannot be cleared', async () => {
    const enclave = await createWallet(createMemoryStorage());
    const { default: TelegramAuth } = await import('./auth/TelegramAuth');
    await enclave.setupBiometricAuthClass(TelegramAuth);
    await enableBiometrics(enclave);
    const session = await enclave.authorizeOrThrow('passcode', false, PASSCODE);

    await enclave.removeAuth('biometric', session.token);

    await expect(enclave.isAuthProvisioned('biometric')).resolves.toBe(false);
    await expect(readSecret(enclave, 'passcode', PASSCODE)).resolves.toBe(SECRET);
  });

  it('refuses Telegram biometrics removed before the app saved its auth types, without a prompt', async () => {
    const storage = createMemoryStorage();
    await createWallet(storage);
    const enclave = await loadTelegramEnclave(storage);
    await enableBiometrics(enclave);
    const session = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
    await enclave.removeAuth('biometric', session.token);

    const reopened = await loadTelegramEnclave(storage);
    await reopened.setAuths(['passcode', 'biometric']);

    await expect(reopened.authorizeOrThrow('biometric')).rejects.toMatchObject({ code: 'auth_not_configured' });
    const { verifyIdentity } = await import('./auth/telegram');
    expect(verifyIdentity).not.toHaveBeenCalled();
    await expect(readSecret(reopened, 'passcode', PASSCODE)).resolves.toBe(SECRET);
  });

  it('resets an Enclave whose Telegram token cannot be cleared, so a new passcode can be set up', async () => {
    const enclave = await createWallet(createMemoryStorage());
    const { default: TelegramAuth } = await import('./auth/TelegramAuth');
    await enclave.setupBiometricAuthClass(TelegramAuth);
    await enableBiometrics(enclave);

    await enclave.reset();

    await expect(enclave.hasStoredSecrets()).resolves.toBe(false);
    const { token } = await enclave.setupAuth('passcode', NEW_PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, token);
    await expect(readSecret(enclave, 'passcode', NEW_PASSCODE)).resolves.toBe(SECRET);
  });

  it('removes a copy of a secret whose save was already queued when the reset started', async () => {
    const storage = createMemoryStorage();
    const enclave = await createWallet(storage);
    const { setItem } = storage;
    const saveStarted = new Deferred();
    const save = new Deferred();
    storage.setItem = async (name, value) => {
      if (name === 'encryptedSecret#1-mainnet') {
        saveStarted.resolve();
        await save.promise;
      }
      return setItem(name, value);
    };

    const copy = enclave.duplicateSecret(ACCOUNT_ID, '1-mainnet');
    await saveStarted.promise;
    const reset = enclave.reset();
    save.resolve();
    await Promise.all([copy, reset]);

    await expect(enclave.hasStoredSecrets()).resolves.toBe(false);
  });

  it('finishes reset before Telegram responds and prevents a new token from overlapping the reset', async () => {
    const storage = createMemoryStorage();
    await createWallet(storage);
    const enclave = await loadTelegramEnclave(storage);
    await enableBiometrics(enclave);

    const { clearBiometricCredentials } = await import('./auth/telegram');
    const removal = new Deferred();
    jest.mocked(clearBiometricCredentials).mockReturnValueOnce(removal.promise);
    const onReset = jest.fn();
    const reset = enclave.reset().then(onReset);
    await pause(0);

    try {
      expect(clearBiometricCredentials).toHaveBeenCalledTimes(1);
      expect(onReset).toHaveBeenCalledTimes(1);
      await expect(enclave.hasStoredSecrets()).resolves.toBe(false);
      await enclave.setupAuth('passcode', PASSCODE);
      await expect(enableBiometrics(enclave)).rejects.toMatchObject({ code: 'auth_setup_in_progress' });
    } finally {
      removal.resolve();
      await reset;
    }

    await enableBiometrics(enclave);
    await expect(enclave.isAuthProvisioned('biometric')).resolves.toBe(true);
  });

  it('keeps every auth and its session when a reset cannot clear the storage', async () => {
    const enclave = await createWallet({ ...createMemoryStorage(), clear: () => Promise.reject(CLEAR_ERROR) });
    const session = await enclave.authorizeOrThrow('passcode', false, PASSCODE);

    await expect(enclave.reset()).rejects.toThrow(CLEAR_ERROR);

    await expect(enclave.exportSecret(ACCOUNT_ID, session.token)).resolves.toBe(SECRET);
  });

  it('keeps the cooldown of the passcode after a failed change of it', async () => {
    const storage = createMemoryStorage();
    await createWallet(storage);
    const enclave = await loadEnclave(createStorageFailingOnce(storage, 'PasscodeAuth:salt'));
    const session = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
    await failUntilCooldown(enclave);

    await expect(enclave.migrateAuth(session.token, 'passcode', NEW_PASSCODE, true)).rejects.toThrow(WRITE_ERROR);

    await expect(enclave.authorizeOrThrow('passcode', false, PASSCODE))
      .rejects.toMatchObject({ code: 'passcode_cooldown' });
  });

  it('takes a new passcode during the cooldown of the previous one', async () => {
    const enclave = await createWallet(createMemoryStorage());
    const session = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
    await failUntilCooldown(enclave);

    await enclave.migrateAuth(session.token, 'passcode', NEW_PASSCODE, true);

    await expect(readSecret(enclave, 'passcode', NEW_PASSCODE)).resolves.toBe(SECRET);
  });

  it('takes a passcode set up after a reset during the cooldown of the previous one', async () => {
    const enclave = await createWallet(createMemoryStorage());
    await failUntilCooldown(enclave);
    await enclave.reset();

    const { token } = await enclave.setupAuth('passcode', NEW_PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, token);

    await expect(readSecret(enclave, 'passcode', NEW_PASSCODE)).resolves.toBe(SECRET);
  });

  it('unlocks with the new passcode when removing the failure count keeps failing', async () => {
    mockElectronBiometrics();
    const storage = createMemoryStorage();
    const enclave = await loadEnclave(storage);
    const current = await enclave.setupAuth('biometric');
    await enclave.importSecret(ACCOUNT_ID, SECRET, current.token);

    const session = await enclave.authorizeOrThrow('biometric');
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw LOCAL_STORAGE_ERROR;
    });

    await enclave.migrateAuth(session.token, 'passcode', NEW_PASSCODE, true);

    const reopened = await loadEnclave(storage);
    await expect(readSecret(reopened, 'passcode', NEW_PASSCODE)).resolves.toBe(SECRET);
    await failUntilCooldown(reopened);
  });

  it('allows only one passcode replacement to use a live session', async () => {
    const enclave = await createWallet(createMemoryStorage());
    const session = await enclave.authorizeOrThrow('passcode', true, PASSCODE);

    const first = enclave.migrateAuth(session.token, 'passcode', NEW_PASSCODE, true);
    await expect(enclave.migrateAuth(session.token, 'passcode', CONCURRENT_PASSCODE, true))
      .rejects.toMatchObject({ code: 'auth_setup_in_progress' });
    await first;

    await expect(readSecret(enclave, 'passcode', NEW_PASSCODE)).resolves.toBe(SECRET);
  });

  it('lets an operation that waits read its secret after the user authorizes another one', async () => {
    const enclave = await createWallet(createMemoryStorage());
    const waiting = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
    const another = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
    enclave.releaseSession(another.token);

    await expect(enclave.exportSecret(ACCOUNT_ID, waiting.token)).resolves.toBe(SECRET);
  });

  it('ends every session of the old passcode when the passcode changes', async () => {
    const enclave = await createWallet(createMemoryStorage());
    const waiting = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
    const change = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
    await enclave.migrateAuth(change.token, 'passcode', NEW_PASSCODE, true);

    await expect(enclave.exportSecret(ACCOUNT_ID, waiting.token)).rejects.toMatchObject({ code: 'session_expired' });
  });

  it('refuses a passcode change while another tab is changing the passcode', async () => {
    const restoreLocks = mockExclusiveWebLocks();

    try {
      const storage = createMemoryStorage();
      await createWallet(storage);
      const parked = createParkedWriteStorage(storage);
      const firstTab = await loadEnclave(parked.storage);
      const secondTab = await loadEnclave(storage);
      const firstSession = await firstTab.authorizeOrThrow('passcode', false, PASSCODE);
      const secondSession = await secondTab.authorizeOrThrow('passcode', false, PASSCODE);

      const change = firstTab.migrateAuth(firstSession.token, 'passcode', NEW_PASSCODE, true);
      await parked.waitForWrite();
      await expect(secondTab.migrateAuth(secondSession.token, 'passcode', CONCURRENT_PASSCODE, true))
        .rejects.toMatchObject({ code: 'auth_setup_in_progress' });
      parked.release();
      await change;

      await expect(readSecret(secondTab, 'passcode', NEW_PASSCODE)).resolves.toBe(SECRET);
    } finally {
      restoreLocks();
    }
  });

  it('exports a secret imported under the same master key', async () => {
    const storage = createMemoryStorage();
    const enclave = await loadEnclave(storage);

    const setupSession = await enclave.setupAuth('passcode', PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, setupSession.token);

    const readSession = await enclave.authorize('passcode', false, PASSCODE);

    await expect(enclave.exportSecret(ACCOUNT_ID, readSession!.token)).resolves.toBe(SECRET);
  });

  it('reads several secrets for one use of the session and leaves out an id with none', async () => {
    const storage = createMemoryStorage();
    const enclave = await loadEnclave(storage);

    const setupSession = await enclave.setupAuth('passcode', PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, setupSession.token);
    const importSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.importSecret('1-mainnet', 'other secret', importSession!.token);

    const readSession = await enclave.authorize('passcode', false, PASSCODE);

    await expect(enclave.exportSecrets([ACCOUNT_ID, '1-mainnet', '2-mainnet'], readSession!.token)).resolves.toEqual({
      [ACCOUNT_ID]: SECRET,
      '1-mainnet': 'other secret',
    });
    await expect(enclave.exportSecrets([ACCOUNT_ID], readSession!.token)).rejects.toMatchObject({
      code: 'session_expired',
    });
  });

  it('leaves a damaged secret out of the bulk read, but not a failure of the storage', async () => {
    const storage = createMemoryStorage();
    const enclave = await loadEnclave(storage);

    const setupSession = await enclave.setupAuth('passcode', PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, setupSession.token);
    const importSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.importSecret('1-mainnet', 'other secret', importSession!.token);
    const damagedKey = `${SECRET_STORAGE_KEY_PREFIX}1-mainnet` as const;
    const encrypted = (await storage.getItem(damagedKey))!;
    await storage.setItem(damagedKey, `${encrypted.split(':')[0]}:${btoa('damaged damaged damaged')}`);

    const readSession = await enclave.authorize('passcode', false, PASSCODE);
    await expect(enclave.exportSecrets(['1-mainnet', ACCOUNT_ID], readSession!.token)).resolves.toEqual({
      [ACCOUNT_ID]: SECRET,
    });

    const nextSession = await enclave.authorize('passcode', false, PASSCODE);
    const getItem = storage.getItem.bind(storage);
    jest.spyOn(storage, 'getItem').mockImplementation((key) => (
      key === damagedKey ? Promise.reject(new Error('storage failed')) : getItem(key)
    ));
    await expect(enclave.exportSecrets(['1-mainnet', ACCOUNT_ID], nextSession!.token))
      .rejects.toThrow('storage failed');
  });

  it('refuses to set up an auth over an already initialized storage', async () => {
    const storage = createMemoryStorage();
    const enclave = await loadEnclave(storage);

    const setupSession = await enclave.setupAuth('passcode', PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, setupSession.token);

    // A second setup mints a fresh master key and orphans every secret encrypted under the previous one
    const error = await enclave.setupAuth('passcode', PASSCODE).catch((err) => err);

    expect(error.code).toBe('auth_already_configured');
  });

  // The loser of the race is told something a caller can act on: the setup is in flight, so waiting
  // and retrying works. That is the opposite of finding a master key already minted, and the two are
  // told apart by their codes rather than sharing one
  it('lets only one of two concurrent setups through', async () => {
    const storage = createMemoryStorage();
    const enclave = await loadEnclave(storage);

    const [first, second] = await Promise.allSettled([
      enclave.setupAuth('passcode', PASSCODE),
      enclave.setupAuth('passcode', PASSCODE),
    ]);

    expect(first.status).toBe('fulfilled');
    expect(second.status).toBe('rejected');
    expect((second as PromiseRejectedResult).reason.code).toBe('auth_setup_in_progress');
  });

  it('reports a missing secret as a domain error', async () => {
    const storage = createMemoryStorage();
    const enclave = await loadEnclave(storage);

    const session = await enclave.setupAuth('passcode', PASSCODE);
    const error = await enclave.exportSecret(ACCOUNT_ID, session.token).catch((err) => err);

    expect(error.name).toBe('EnclaveError');
    expect(error.code).toBe('secret_missing');
  });

  it('reports a spent session as a domain error', async () => {
    const storage = createMemoryStorage();
    const enclave = await loadEnclave(storage);

    const session = await enclave.setupAuth('passcode', PASSCODE);
    // The default session carries a single usage, and the import spends it
    await enclave.importSecret(ACCOUNT_ID, SECRET, session.token);

    const error = await enclave.exportSecret(ACCOUNT_ID, session.token).catch((err) => err);

    expect(error.name).toBe('EnclaveError');
    expect(error.code).toBe('session_expired');
  });

  // An interrupted migration or a lost cache leaves the auth configured on disk while the module holds
  // no instance for it, and that is exactly the state the recovery has to authorize from
  it('authorizes against an auth that only exists in storage', async () => {
    const storage = createMemoryStorage();
    const setupEnclave = await loadEnclave(storage);
    const session = await setupEnclave.setupAuth('passcode', PASSCODE);
    await setupEnclave.importSecret(ACCOUNT_ID, SECRET, session.token);

    const freshEnclave = await loadEnclave(storage);
    const restoredSession = await freshEnclave.authorize('passcode', false, PASSCODE);

    expect(restoredSession).toBeDefined();
    await expect(freshEnclave.exportSecret(ACCOUNT_ID, restoredSession!.token)).resolves.toBe(SECRET);
  });

  // Both calls look for an instance while none is registered yet, so a registry that let each add its
  // own would keep the first one and answer every later token with the session it never issued
  it('shares one auth instance between two concurrent authorizations', async () => {
    const storage = createMemoryStorage();
    const setupEnclave = await loadEnclave(storage);
    const session = await setupEnclave.setupAuth('passcode', PASSCODE);
    await setupEnclave.importSecret(ACCOUNT_ID, SECRET, session.token);

    // The lookup that decides whether an auth exists on disk, held open to keep both callers inside
    // the window where neither has registered anything
    const held = createHeldStorage(storage, 'encryptedMasterKey:auth-passcode');
    const freshEnclave = await loadEnclave(held.storage);

    const firstAuthorization = freshEnclave.authorize('passcode', false, PASSCODE);
    const secondAuthorization = freshEnclave.authorize('passcode', false, PASSCODE);
    await held.waitForCalls(2);

    // Released one by one, so the second session is the later one and the assertion has one answer
    held.release();
    await firstAuthorization;
    held.release();
    const second = await secondAuthorization;
    held.passThrough();

    await expect(freshEnclave.exportSecret(ACCOUNT_ID, second!.token)).resolves.toBe(SECRET);
  });

  it('refuses to authorize when no auth is configured', async () => {
    const enclave = await loadEnclave(createMemoryStorage());

    await expect(enclave.authorize('passcode', false, PASSCODE)).resolves.toBeUndefined();
    await expect(enclave.isAuthProvisioned('passcode')).resolves.toBe(false);
  });

  // The app builds its auth instances from the cached `authTypes` without reading the storage, so a
  // storage that lost its data still has a passcode auth to answer the unlock screen with
  it('names an auth whose stored data is gone', async () => {
    const enclave = await loadEnclave(createMemoryStorage());
    await enclave.setAuths(['passcode']);

    await expect(enclave.authorizeOrThrow('passcode', false, PASSCODE))
      .rejects.toMatchObject({ code: 'auth_not_configured' });
  });

  it('names a refused passcode apart from missing data', async () => {
    const enclave = await loadEnclave(createMemoryStorage());
    await enclave.setupAuth('passcode', PASSCODE);

    await expect(enclave.authorizeOrThrow('passcode', false, WRONG_PASSCODE))
      .rejects.toMatchObject({ code: 'wrong_passcode' });
  });
});

// An older build wrote a new passcode's records apart from the master key wrapped under it, and could stop in between
async function writeCutShortPasscodeChange(storage: SimpleStorage, passcode: string) {
  const { default: PasscodeAuth } = await import('./auth/PasscodeAuth');
  const { entries } = await new PasscodeAuth(storage).setup(passcode);
  await storage.setItems(entries.filter(([key]) => key !== 'PasscodeAuth:opensMasterKey'));
}

describe('enclave with a passcode and Touch ID', () => {
  afterEach(() => {
    window.electron = undefined;
  });

  // A wallet whose Touch ID sits next to its passcode, with the session of each way in
  async function setupBothAuths(storage = createMemoryStorage()) {
    window.electron = {
      getIsTouchIdSupported: () => Promise.resolve(true),
      encryptPassword: (password: string) => Promise.resolve(`encrypted:${password}`),
      decryptPassword: (encrypted: string) => Promise.resolve(encrypted.replace(/^encrypted:/, '')),
    } as Partial<NonNullable<typeof window.electron>> as NonNullable<typeof window.electron>;
    const enclave = await loadEnclave(storage);
    const { default: ElectronAuth } = await import('./auth/ElectronAuth');
    await enclave.setupBiometricAuthClass(ElectronAuth);

    const setupSession = await enclave.setupAuth('passcode', PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, setupSession.token);
    const passcodeSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.migrateAuth(passcodeSession!.token, 'biometric', undefined, false);

    return enclave;
  }

  it('removes an auth only with a live session', async () => {
    const enclave = await setupBothAuths();
    const session = await enclave.authorize('passcode', false, PASSCODE, 1);
    await enclave.exportSecret(ACCOUNT_ID, session!.token);

    await expect(enclave.removeAuth('biometric', session!.token)).rejects.toMatchObject({ code: 'session_expired' });
    expect(await enclave.isAuthProvisioned('biometric')).toBe(true);

    const nextSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.removeAuth('biometric', nextSession!.token);

    expect(await enclave.isAuthProvisioned('biometric')).toBe(false);
  });

  it('removes an auth only with a session of the way in that stays', async () => {
    const enclave = await setupBothAuths();
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.removeAuth('biometric', session!.token)).rejects.toMatchObject({ code: 'wrong_auth' });
    expect(await enclave.isAuthProvisioned('biometric')).toBe(true);
  });

  it('keeps Touch ID while the passcode no longer opens the master key', async () => {
    const storage = createMemoryStorage();
    const enclave = await setupBothAuths(storage);
    await writeCutShortPasscodeChange(storage, '222222');
    const session = await enclave.authorize('passcode', false, '222222');

    await expect(enclave.removeAuth('biometric', session!.token)).rejects.toThrow();
    expect(await enclave.isAuthProvisioned('biometric')).toBe(true);
  });

  it('keeps Touch ID when only a session of the previous passcode opens the master key', async () => {
    const storage = createMemoryStorage();
    const enclave = await setupBothAuths(storage);
    const previous = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
    await writeCutShortPasscodeChange(storage, '222222');
    await enclave.authorizeOrThrow('passcode', false, '222222');

    await expect(enclave.exportSecret(ACCOUNT_ID, previous.token)).resolves.toBe(SECRET);

    const { default: PasscodeAuth } = await import('./auth/PasscodeAuth');
    await expect(PasscodeAuth.opensMasterKey(storage)).resolves.toBe(false);
  });

  it('changes the passcode only with a passcode session', async () => {
    const enclave = await setupBothAuths();
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.migrateAuth(session!.token, 'passcode', '222222', true))
      .rejects.toMatchObject({ code: 'wrong_auth' });
    expect(await enclave.isAuthProvisioned('biometric')).toBe(true);
    await expect(enclave.authorizeOrThrow('passcode', false, PASSCODE)).resolves.toBeDefined();

    const passcodeSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.migrateAuth(passcodeSession!.token, 'passcode', '222222', true);

    await expect(enclave.authorizeOrThrow('passcode', false, '222222')).resolves.toBeDefined();
    expect(await enclave.isAuthProvisioned('biometric')).toBe(true);
  });
});

describe('enclave with the desktop Touch ID auth', () => {
  type FakeShell = NonNullable<typeof window.electron>;

  // The main process as the renderer sees it: `safeStorage` behind the shell's own prompt, and in shells
  // with the keychain module an item store that macOS guards with its own prompt
  function createShell({ hasKeychain }: { hasKeychain: boolean }) {
    const items = new Map<string, string>();
    const shell = {
      getIsTouchIdSupported: () => Promise.resolve(true),
      encryptPassword: jest.fn((password: string) => Promise.resolve(`encrypted:${password}`)),
      decryptPassword: jest.fn((encrypted: string) => Promise.resolve(encrypted.replace(/^encrypted:/, ''))),
      ...(hasKeychain && {
        getIsKeychainSupported: () => Promise.resolve(true),
        keychainStore: jest.fn((account: string, data: string) => {
          items.set(account, data);
          return Promise.resolve();
        }),
        keychainRead: jest.fn((account: string) => Promise.resolve(
          items.has(account) ? { status: 'ok' as const, data: items.get(account) } : { status: 'missing' as const },
        )),
        keychainRemove: jest.fn((account: string) => {
          items.delete(account);
          return Promise.resolve();
        }),
      }),
    };

    return { shell, items };
  }

  async function loadDesktopEnclave(storage: SimpleStorage, shell: Partial<FakeShell>) {
    window.electron = shell as FakeShell;
    const enclave = await loadEnclave(storage);
    const { default: ElectronAuth } = await import('./auth/ElectronAuth');
    await enclave.setupBiometricAuthClass(ElectronAuth);

    return enclave;
  }

  // A wallet whose Touch ID was turned on next to its passcode by a shell without the keychain module
  async function setupPasscodeAndTouchId(storage: SimpleStorage) {
    const enclave = await loadDesktopEnclave(storage, createShell({ hasKeychain: false }).shell);
    const session = await enclave.setupAuth('passcode', PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, session.token);
    const passcodeSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.migrateAuth(passcodeSession!.token, 'biometric', undefined, false);
  }

  afterEach(() => {
    window.electron = undefined;
  });

  it('moves the key material of a wallet with a passcode into the keychain on unlock, under one prompt', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeDefined();

    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(shell.decryptPassword).toHaveBeenCalledTimes(1);
    expect(shell.keychainRead).not.toHaveBeenCalled();
    expect(items.size).toBe(1);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeUndefined();

    const nextSession = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, nextSession!.token)).resolves.toBe(SECRET);
    expect(shell.keychainRead).toHaveBeenCalledTimes(1);
    expect(shell.decryptPassword).toHaveBeenCalledTimes(1);
  });

  it('gives the moved session exactly the reads the caller asked for', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);

    const enclave = await loadDesktopEnclave(storage, createShell({ hasKeychain: true }).shell);
    const session = await enclave.authorize('biometric', false, undefined, 1);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).rejects.toMatchObject({ code: 'session_expired' });
  });

  it('moves the key material without rewrapping the master key', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);
    const wrappedMasterKey = await storage.getItem('encryptedMasterKey:auth-biometric');
    expect(wrappedMasterKey).toBeDefined();

    const enclave = await loadDesktopEnclave(storage, createShell({ hasKeychain: true }).shell);
    await enclave.authorize('biometric', false);

    expect(await storage.getItem('ElectronAuth:keychainAccount')).toBeDefined();
    expect(await storage.getItem('encryptedMasterKey:auth-biometric')).toBe(wrappedMasterKey);
  });

  it('finishes a move cut short after the item was stored', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);
    const { removeItem } = storage;
    let isBlobRemovalBroken = true;
    storage.removeItem = (name) => (
      isBlobRemovalBroken && name === 'ElectronAuth:encryptedKeyMaterial'
        ? Promise.reject(new Error('storage is busy'))
        : removeItem(name)
    );

    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeDefined();

    isBlobRemovalBroken = false;
    const nextSession = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, nextSession!.token)).resolves.toBe(SECRET);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeUndefined();
    expect(items.size).toBe(1);

    const lastSession = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, lastSession!.token)).resolves.toBe(SECRET);
    expect(shell.keychainRead).toHaveBeenCalledTimes(1);
  });

  // A bundle from before the keychain turns Touch ID back on into a new blob and leaves the account it does not know
  it('unlocks with a blob written after the move by a bundle without the keychain', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);
    const { shell, items } = createShell({ hasKeychain: true });
    await (await loadDesktopEnclave(storage, shell)).authorize('biometric', false);
    const movedAccount = await storage.getItem('ElectronAuth:keychainAccount');

    const legacyEnclave = await loadDesktopEnclave(storage, createShell({ hasKeychain: false }).shell);
    const passcodeSession = await legacyEnclave.authorize('passcode', false, PASSCODE);
    await legacyEnclave.removeAuth('biometric', passcodeSession!.token);
    const nextPasscodeSession = await legacyEnclave.authorize('passcode', false, PASSCODE);
    await legacyEnclave.migrateAuth(nextPasscodeSession!.token, 'biometric', undefined, false);
    await storage.setItem('ElectronAuth:keychainAccount', movedAccount!);

    const enclave = await loadDesktopEnclave(storage, shell);
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(items.size).toBe(1);
  });

  it('keeps `safeStorage` while the passcode cannot be checked', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);
    await storage.removeItem('PasscodeAuth:verifier');

    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(items.size).toBe(0);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeDefined();
  });

  it('keeps `safeStorage` while a passcode change cut short leaves a passcode that opens nothing', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);
    await writeCutShortPasscodeChange(storage, '222222');

    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(items.size).toBe(0);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeDefined();
  });

  it('moves the key material of an older wallet once its passcode has opened the wallet', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);
    // A wallet set up by a bundle that recorded no such proof
    await storage.removeItem('PasscodeAuth:opensMasterKey');

    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);
    await enclave.authorize('biometric', false);
    expect(items.size).toBe(0);

    const passcodeSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.exportSecret(ACCOUNT_ID, passcodeSession!.token);
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(items.size).toBe(1);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeUndefined();
  });

  // The keychain item would not follow the wallet to a new Mac, and nothing else would
  it('keeps a wallet without a passcode in `safeStorage`', async () => {
    const storage = createMemoryStorage();
    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);

    const setupSession = await enclave.setupAuth('biometric');
    await enclave.importSecret(ACCOUNT_ID, SECRET, setupSession.token);
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(items.size).toBe(0);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeDefined();
  });

  it('keeps `safeStorage` when Touch ID replaces the passcode', async () => {
    const storage = createMemoryStorage();
    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);

    const setupSession = await enclave.setupAuth('passcode', PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, setupSession.token);
    const passcodeSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.migrateAuth(passcodeSession!.token, 'biometric', undefined, true);

    expect(items.size).toBe(0);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeDefined();
  });

  it('puts Touch ID turned on next to a passcode straight into the keychain', async () => {
    const storage = createMemoryStorage();
    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);

    const setupSession = await enclave.setupAuth('passcode', PASSCODE);
    await enclave.importSecret(ACCOUNT_ID, SECRET, setupSession.token);
    const passcodeSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.migrateAuth(passcodeSession!.token, 'biometric', undefined, false);
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(items.size).toBe(1);
    expect(shell.encryptPassword).not.toHaveBeenCalled();
  });

  it('moves the key material on the first unlock after a passcode change', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);
    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);
    const passcodeSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.migrateAuth(passcodeSession!.token, 'passcode', '222222', true);

    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(items.size).toBe(1);
  });

  it.each([
    ['Touch ID is turned off', async (enclave: Enclave) => {
      const session = await enclave.authorizeOrThrow('passcode', false, PASSCODE);
      await enclave.removeAuth('biometric', session.token);
    }],
    ['the Enclave is reset', (enclave: Enclave) => enclave.reset()],
  ])('removes the keychain item when %s', async (_, remove) => {
    const storage = createMemoryStorage();
    const { shell, items } = createShell({ hasKeychain: true });
    const enclave = await loadDesktopEnclave(storage, shell);
    await enclave.setupAuth('passcode', PASSCODE);
    const passcodeSession = await enclave.authorize('passcode', false, PASSCODE);
    await enclave.migrateAuth(passcodeSession!.token, 'biometric', undefined, false);
    expect(items.size).toBe(1);

    await remove(enclave);
    await pause(0);

    expect(items.size).toBe(0);
    expect(await storage.getItem('ElectronAuth:keychainAccount')).toBeUndefined();
  });

  it('unlocks as before when the move fails', async () => {
    const storage = createMemoryStorage();
    await setupPasscodeAndTouchId(storage);

    const { shell } = createShell({ hasKeychain: true });
    shell.keychainStore = jest.fn((_account: string, _data: string) => Promise.reject(
      new Error('Keychain: store failed with OSStatus -34018'),
    ));
    const enclave = await loadDesktopEnclave(storage, shell);
    const session = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, session!.token)).resolves.toBe(SECRET);
    expect(await storage.getItem('ElectronAuth:encryptedKeyMaterial')).toBeDefined();

    const nextSession = await enclave.authorize('biometric', false);

    await expect(enclave.exportSecret(ACCOUNT_ID, nextSession!.token)).resolves.toBe(SECRET);
  });
});
