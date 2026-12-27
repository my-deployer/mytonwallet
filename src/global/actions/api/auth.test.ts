import type { AccountType, GlobalState } from '../../types';
import {
  AppState, AuthState, SignDataState, TransferState, WalletConnectPayState,
} from '../../types';

import { callApi, callApiWithThrow } from '../../../api';
import { enclave, legacyAuth } from '../../../enclave';
import { EnclaveError, PasscodeCooldownError } from '../../../enclave/errors';
import { holdAccountCreationSession } from '../../helpers/auth';
import { addActionHandler, getActions, getGlobal, setGlobal } from '../../index';
import { selectCurrentNetwork, selectIsCardAccountPending } from '../../selectors';
import { getIsAccountSwitchCurrent, switchAccount, switchToCardAccount } from './auth';

jest.mock('../../index', () => ({
  addActionHandler: jest.fn(),
  getGlobal: jest.fn(),
  setGlobal: jest.fn(),
  getActions: jest.fn(() => ({})),
}));

jest.mock('../../../api', () => ({
  callApi: jest.fn(() => Promise.resolve(true)),
  callApiWithThrow: jest.fn(),
}));

jest.mock('../../../enclave', () => ({
  ...jest.requireActual('../../../enclave/legacy/migration'),
  enclave: {
    setupAuth: jest.fn(),
    authorize: jest.fn(),
    authorizeOrThrow: jest.fn(),
    isAuthProvisioned: jest.fn(() => Promise.resolve(false)),
    hasProvisionedAuth: jest.fn(() => Promise.resolve(false)),
    hasStoredSecrets: jest.fn(() => Promise.resolve(true)),
    reset: jest.fn(),
    importSecret: jest.fn(),
    duplicateSecret: jest.fn(),
    prepareSecretRemovals: jest.fn().mockResolvedValue([]),
    removeSecret: jest.fn(),
    migrateAuth: jest.fn(),
    removeAuth: jest.fn(),
  },
  legacyAuth: {
    migrateFromLegacy: jest.fn(),
    migrateFromLegacyBiometric: jest.fn(),
    getPasswordFromLegacyBiometrics: jest.fn(),
  },
}));

type ActionHandler = (global: GlobalState, actions: AnyLiteral, payload?: AnyLiteral) => unknown;

function getHandler(name: string): ActionHandler {
  const call = (addActionHandler as jest.Mock).mock.calls.find(([actionName]) => actionName === name);
  return call![1] as ActionHandler;
}

const ACCOUNT_ID = '0-ton-mainnet';
const REUSED_ACCOUNT_ID = '2-mainnet';
const REUSED_ACCOUNT_ADDRESS = 'new-address';
const PASSWORD = '123456';
const PIN = '1234';
const WRONG_PASSCODE_ERROR = new EnclaveError('wrong_passcode', 'PasscodeAuth: Invalid passcode');
const MNEMONIC = 'plastic burst injury easily panther auto snack call volume humor ritual thrive'.split(' ');

function makeGlobal(overrides: Partial<GlobalState>): GlobalState {
  return {
    auth: {},
    byAccountId: {},
    settings: { isTestnet: false, byAccountId: {} },
    accounts: {
      byId: {
        [ACCOUNT_ID]: { title: 'Wallet', type: 'mnemonic', byChain: { ton: { address: 'ton-address' } } },
      },
    },
    ...overrides,
  } as unknown as GlobalState;
}

describe('add-account routing', () => {
  let store: GlobalState;

  beforeEach(() => {
    (setGlobal as jest.Mock).mockClear();
    (getGlobal as jest.Mock).mockImplementation(() => store);
    (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
      store = next;
    });
  });

  async function run(name: string, global: GlobalState, actions: AnyLiteral = {}, payload?: AnyLiteral) {
    store = global;
    await getHandler(name)(store, actions, payload);
    return store;
  }

  it('removes an imported preview when the user switches accounts during import', async () => {
    (callApiWithThrow as jest.Mock).mockImplementationOnce(() => {
      store = { ...store, isTemporaryViewAccountOpening: undefined };
      return Promise.resolve({ accountId: 'preview', byChain: {} });
    });

    await run('openTemporaryViewAccount', makeGlobal({ currentAccountId: ACCOUNT_ID }), {}, {
      addressByChain: { ton: 'preview-address' },
    });

    expect(callApiWithThrow).toHaveBeenCalledWith('removeAccount', 'preview', undefined);
    expect(store.currentTemporaryViewAccountId).toBeUndefined();
  });

  it('returns to search and restores the wallet if the preview activation reply is lost', async () => {
    const actions = { showError: jest.fn(), resumeSearch: jest.fn() };
    let workerAccount = ACCOUNT_ID;
    (callApiWithThrow as jest.Mock).mockImplementation((method, accountId, _, __, expectedId) => {
      if (method === 'importViewAccount') return Promise.resolve({ accountId: 'preview', byChain: {} });
      if (method === 'activateAccount' && accountId === 'preview') {
        workerAccount = accountId;
        return Promise.reject(new Error('Lost reply'));
      }
      if (method === 'activateAccount' && workerAccount === expectedId) workerAccount = accountId;
      return Promise.resolve();
    });

    await run('openTemporaryViewAccount', makeGlobal({ currentAccountId: ACCOUNT_ID }), actions, {
      addressByChain: { ton: 'preview-address' },
    });

    expect(workerAccount).toBe(ACCOUNT_ID);
    expect(store.currentTemporaryViewAccountId).toBeUndefined();
    expect(store.isTemporaryViewAccountOpening).toBeUndefined();
    expect(actions.resumeSearch).toHaveBeenCalled();
    (callApiWithThrow as jest.Mock).mockReset();
  });

  // The account selector can unmount before it ends its own loading, and the next "Add Wallet" would show it
  it.each([
    ['with a backup', undefined, AppState.Auth],
    ['for a dapp', { isCreatingAccount: true }, undefined],
  ])('ends the loading of the account selector once a wallet %s is created', async (
    _, dappConnectRequest, appState,
  ) => {
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce([{ accountId: '1-mainnet', byChain: {} }]);

    const global = await run('createAccount', makeGlobal({
      auth: { method: 'createAccount', mnemonic: MNEMONIC },
      accounts: { ...makeGlobal({}).accounts!, isLoading: true },
      enclaveSession: { token: 'passcode:aa' },
      dappConnectRequest,
    } as unknown as Partial<GlobalState>), { skipCheckMnemonic: jest.fn() });

    expect(global.appState).toBe(appState);
    expect(global.auth.isLoading).toBeUndefined();
    expect(global.accounts!.isLoading).toBeUndefined();
  });

  // A password entered in the "Add Wallet" modal yields a usage-counted session, which global state
  // cannot recognise as valid. The token it produced is what proves the flow is already authorized.
  it('proceeds to mnemonic entry when the account selector already authorized', async () => {
    const result = await run('startImportingWallet', makeGlobal({
      authTypes: ['passcode'],
      enclaveSession: { token: 'passcode:aa' },
    }), {}, { enclaveToken: 'passcode:aa' });

    expect(result.auth.state).toBe(AuthState.importWallet);
  });

  it('asks for the password when there is no session at all', async () => {
    const result = await run('startImportingWallet', makeGlobal({ authTypes: ['passcode'] }));

    expect(result.auth.state).toBe(AuthState.importWalletCheckPassword);
  });

  // Accounts exist but `authTypes` is empty: the user still lives on legacy auth and has a password.
  // Offering to create a new one strands the legacy secrets outside the Enclave.
  it('asks a not-yet-migrated user for the existing password instead of creating a new one', async () => {
    const result = await run('startImportingWallet', makeGlobal({}));

    expect(result.auth.state).toBe(AuthState.importWalletCheckPassword);
  });

  // Adding a wallet reveals or accepts secret words, which the Remember Passcode window must not unlock
  it('asks for the password to import while the Remember Passcode window is open', async () => {
    const result = await run('startImportingWallet', makeGlobal({
      authTypes: ['passcode'],
      enclaveSession: { token: 'passcode:aa', validUntil: Date.now() + 60_000 },
    }));

    expect(result.auth.state).toBe(AuthState.importWalletCheckPassword);
  });

  it('asks for the password to create a wallet while the Remember Passcode window is open', async () => {
    const actions = { createAccount: jest.fn() };
    const result = await run('startCreatingWallet', makeGlobal({
      authTypes: ['passcode'],
      enclaveSession: { token: 'passcode:aa', validUntil: Date.now() + 60_000 },
    }), actions);

    expect(result.auth.state).toBe(AuthState.checkPassword);
    expect(actions.createAccount).not.toHaveBeenCalled();
  });

  it('shows the password screen inside the auth flow when creating a wallet', async () => {
    const result = await run('startCreatingWallet', makeGlobal({ authTypes: ['passcode'] }));

    expect(result.auth.state).toBe(AuthState.checkPassword);
    expect(result.appState).toBe(AppState.Auth);
  });

  // The creation path fails more quietly than the import one, since the screen it wants is never
  // mounted for an existing wallet, so an unanswered request for a password shows up as a spinner
  // that never resolves rather than as a screen the user can recognise.
  it('starts creating the wallet when the account selector already authorized', async () => {
    const actions = { createAccount: jest.fn() };
    const result = await run('startCreatingWallet', makeGlobal({
      authTypes: ['passcode'],
      enclaveSession: { token: 'passcode:aa' },
    }), actions, { enclaveToken: 'passcode:aa' });

    expect(result.auth.state).toBe(AuthState.safetyRules);
    expect(actions.createAccount).toHaveBeenCalled();
  });

  it('does not offer to create a password to a not-yet-migrated user after the mnemonic is entered', async () => {
    const actions = { confirmDisclaimer: jest.fn() };
    const result = await run('afterImportMnemonic', makeGlobal({}), actions, { mnemonic: MNEMONIC });

    expect(result.auth.state).toBeUndefined();
    expect(actions.confirmDisclaimer).toHaveBeenCalled();
  });
});

describe('auth setup over existing storage', () => {
  let store: GlobalState;

  /** Reproduces what the storage answers once the auth of the given type is provisioned, or none is. */
  function stubStorage({ authType, hasSecrets }: { authType?: 'passcode' | 'biometric'; hasSecrets: boolean }) {
    (enclave.hasProvisionedAuth as jest.Mock).mockResolvedValue(Boolean(authType));
    (enclave.isAuthProvisioned as jest.Mock).mockImplementation((type: string) => Promise.resolve(type === authType));
    (enclave.hasStoredSecrets as jest.Mock).mockResolvedValue(hasSecrets);
  }

  beforeEach(() => {
    (setGlobal as jest.Mock).mockClear();
    (getGlobal as jest.Mock).mockImplementation(() => store);
    (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
      store = next;
    });
    (enclave.setupAuth as jest.Mock).mockReset();
    (enclave.authorize as jest.Mock).mockReset();
    (enclave.authorizeOrThrow as jest.Mock).mockReset();
    (enclave.isAuthProvisioned as jest.Mock).mockReset();
    (enclave.hasProvisionedAuth as jest.Mock).mockReset();
    (enclave.hasStoredSecrets as jest.Mock).mockReset();
    // Emptying the storage is what makes the setup that follows the reset possible, so the stubs have to
    // stop reporting the auth that was just destroyed
    (enclave.reset as jest.Mock).mockReset().mockImplementation(() => {
      stubStorage({ hasSecrets: false });
      return Promise.resolve();
    });
    stubStorage({ hasSecrets: false });
  });

  async function createPassword(actions: AnyLiteral = { createAccount: jest.fn() }) {
    store = makeGlobal({});
    await getHandler('createPassword')(store, actions, { password: PASSWORD });
    return store;
  }

  async function setupBiometricAuth(actions: AnyLiteral = { createAccount: jest.fn() }) {
    store = makeGlobal({});
    await getHandler('setupBiometricAuth')(store, actions);
    return store;
  }

  async function confirmPin(actions: AnyLiteral = { skipBiometrics: jest.fn() }) {
    store = makeGlobal({ auth: { pin: PIN } as GlobalState['auth'] });
    await getHandler('confirmPin')(store, actions, { isImporting: true });
    return store;
  }

  it('sets the auth up when the storage holds none', async () => {
    (enclave.setupAuth as jest.Mock).mockResolvedValue({ token: 'passcode:new' });

    const result = await createPassword();

    expect(enclave.setupAuth).toHaveBeenCalledWith('passcode', PASSWORD);
    expect(enclave.authorizeOrThrow).not.toHaveBeenCalled();
    expect(result.enclaveSession).toEqual({ token: 'passcode:new' });
  });

  // Setting an auth up a second time mints a fresh master key and seals every stored secret under a key
  // nothing can reproduce, so a storage that is already configured has to be authorized against
  it('authorizes against an auth the storage already holds', async () => {
    stubStorage({ authType: 'passcode', hasSecrets: true });
    (enclave.authorizeOrThrow as jest.Mock).mockResolvedValue({ token: 'passcode:resumed' });
    const actions = { createAccount: jest.fn() };

    const result = await createPassword(actions);

    expect(enclave.setupAuth).not.toHaveBeenCalled();
    expect(enclave.authorizeOrThrow).toHaveBeenCalledWith('passcode', false, PASSWORD);
    expect(result.enclaveSession).toEqual({ token: 'passcode:resumed' });
    expect(actions.createAccount).toHaveBeenCalled();
  });

  it('says the password is wrong when it does not open the existing auth', async () => {
    stubStorage({ authType: 'passcode', hasSecrets: true });
    (enclave.authorizeOrThrow as jest.Mock).mockRejectedValue(WRONG_PASSCODE_ERROR);

    const result = await createPassword();

    expect(result.auth.error).toBe('Wrong password, please try again.');
    expect(result.auth.isLoading).toBe(false);
  });

  // An auth left behind by a setup that never imported anything guards nothing, and asking for the
  // password that opens it would ask the user to guess something with no wallet behind it
  it('clears an auth that guards no secrets and sets one up anew', async () => {
    stubStorage({ authType: 'passcode', hasSecrets: false });
    (enclave.setupAuth as jest.Mock).mockResolvedValue({ token: 'passcode:fresh' });

    const result = await createPassword();

    expect(enclave.reset).toHaveBeenCalled();
    expect(enclave.setupAuth).toHaveBeenCalledWith('passcode', PASSWORD);
    expect(enclave.authorizeOrThrow).not.toHaveBeenCalled();
    expect(result.enclaveSession).toEqual({ token: 'passcode:fresh' });
  });

  it('keeps an auth that still guards secrets', async () => {
    stubStorage({ authType: 'passcode', hasSecrets: true });
    (enclave.authorizeOrThrow as jest.Mock).mockResolvedValue({ token: 'passcode:resumed' });

    await createPassword();

    expect(enclave.reset).not.toHaveBeenCalled();
  });

  // The master key is one per storage, so a leftover passcode auth is what `setupAuth('biometric')`
  // refuses over, even though no biometric auth was ever provisioned
  it('clears a leftover auth of another type before setting up biometrics', async () => {
    stubStorage({ authType: 'passcode', hasSecrets: false });
    (enclave.setupAuth as jest.Mock).mockResolvedValue({ token: 'biometric:fresh' });

    const result = await setupBiometricAuth();

    expect(enclave.reset).toHaveBeenCalled();
    expect(enclave.setupAuth).toHaveBeenCalledWith('biometric');
    expect(result.enclaveSession).toEqual({ token: 'biometric:fresh' });
  });

  it('authorizes against a biometric auth the storage already holds', async () => {
    stubStorage({ authType: 'biometric', hasSecrets: true });
    (enclave.authorizeOrThrow as jest.Mock).mockResolvedValue({ token: 'biometric:resumed' });

    const result = await setupBiometricAuth();

    expect(enclave.reset).not.toHaveBeenCalled();
    expect(enclave.setupAuth).not.toHaveBeenCalled();
    expect(result.enclaveSession).toEqual({ token: 'biometric:resumed' });
  });

  // Nothing was being set up on this path, so naming the setup would send the user looking in the
  // wrong place for what is a declined or failed confirmation
  it('reports a refused confirmation rather than a failed setup', async () => {
    stubStorage({ authType: 'biometric', hasSecrets: true });
    (enclave.authorizeOrThrow as jest.Mock)
      .mockRejectedValue(new Error('ElectronAuth: user presence was not confirmed'));

    const result = await setupBiometricAuth();

    expect(result.auth.error).toBe('Biometric confirmation failed.');
    expect(result.auth.isLoading).toBe(false);
  });

  // An interrupted import leaves its code with no wallet behind it, and the next import replaces that code
  it('clears a code that guards no secrets and sets the new one up', async () => {
    stubStorage({ authType: 'passcode', hasSecrets: false });
    (enclave.setupAuth as jest.Mock).mockResolvedValue({ token: 'passcode:fresh' });
    const actions = { skipBiometrics: jest.fn() };

    const result = await confirmPin(actions);

    expect(enclave.reset).toHaveBeenCalled();
    expect(enclave.setupAuth).toHaveBeenCalledWith('passcode', PIN);
    expect(result.enclaveSession).toEqual({ token: 'passcode:fresh' });
    expect(actions.skipBiometrics).toHaveBeenCalled();
  });

  it('authorizes the code against an auth that still guards secrets', async () => {
    stubStorage({ authType: 'passcode', hasSecrets: true });
    (enclave.authorizeOrThrow as jest.Mock).mockResolvedValue({ token: 'passcode:resumed' });

    const result = await confirmPin();

    expect(enclave.reset).not.toHaveBeenCalled();
    expect(enclave.setupAuth).not.toHaveBeenCalled();
    expect(enclave.authorizeOrThrow).toHaveBeenCalledWith('passcode', false, PIN);
    expect(result.enclaveSession).toEqual({ token: 'passcode:resumed' });
  });

  // The confirmation has spent the code, so a failure sends the user back to enter it again
  it('returns to the code entry with an error when the code does not open the existing auth', async () => {
    stubStorage({ authType: 'passcode', hasSecrets: true });
    (enclave.authorizeOrThrow as jest.Mock).mockRejectedValue(WRONG_PASSCODE_ERROR);

    const result = await confirmPin();

    expect(result.auth.error).toBe('Wrong code, please try again');
    expect(result.auth.state).toBe(AuthState.importWalletCreatePin);
    expect(result.enclaveSession).toBeUndefined();
  });

  // A code refused during the wait was never checked, so blaming it would send the user guessing
  it('says how long to wait when the existing auth is cooling down', async () => {
    stubStorage({ authType: 'passcode', hasSecrets: true });
    (enclave.authorizeOrThrow as jest.Mock).mockRejectedValue(new PasscodeCooldownError(Date.now() + 5 * 60_000));

    const result = await confirmPin();

    expect(result.auth.error).toBe('Try again in 5 minutes');
  });
});

/**
 * The screen that starts a migration sets a guard and has no way to await the action, so it waits for
 * one of the callbacks. A throw that escapes a handler leaves that guard set and every later submit,
 * biometric tap and retry returns at it, until the screen is closed and opened again.
 */
describe('a migration handler always answers', () => {
  const CONFIG = { kind: 'native-biometrics' } as const;
  const SESSION = { token: 'passcode:stub' };
  const MIGRATED = {
    session: SESSION,
    privateKeyAccountIds: [],
    migratedAccountIds: [ACCOUNT_ID],
    unreadableAccountIds: [],
  };

  const globalState = makeGlobal({});
  // Resolved before any `clearAllMocks`, which would drop the registrations made at import time
  const migrateBiometric = getHandler('migrateLegacyBiometricAuth');
  const migratePasscode = getHandler('migrateLegacyAuth');

  beforeEach(() => {
    jest.clearAllMocks();
    (getGlobal as jest.Mock).mockReturnValue(globalState);
    (legacyAuth.getPasswordFromLegacyBiometrics as jest.Mock).mockResolvedValue(PASSWORD);
    (legacyAuth.migrateFromLegacy as jest.Mock).mockResolvedValue(MIGRATED);
    (callApi as jest.Mock).mockResolvedValue([{ accountId: ACCOUNT_ID, mnemonicEncrypted: 'x' }]);
  });

  it('reports a rejected second auth instead of leaving the caller waiting', async () => {
    (enclave.migrateAuth as jest.Mock).mockRejectedValue(
      Object.assign(new Error('Enclave: session is spent'), { code: 'session_expired' }),
    );
    const onSuccess = jest.fn();
    const onError = jest.fn();

    await migrateBiometric(globalState, {}, {
      legacyAuthConfig: CONFIG, isLongSession: false, onSuccess, onError,
    });

    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'dialog',
      errorCode: expect.stringContaining('mig-secondAuth-session_expired'),
    }));
  });

  // The step before the migration owns its own prompt, and dismissing that one stops it just as squarely
  it('reports a dismissed biometric prompt from the legacy store', async () => {
    (legacyAuth.getPasswordFromLegacyBiometrics as jest.Mock).mockRejectedValue(
      Object.assign(new Error('The operation was not allowed'), { name: 'NotAllowedError' }),
    );
    const onSuccess = jest.fn();
    const onError = jest.fn();

    await migrateBiometric(globalState, {}, {
      legacyAuthConfig: CONFIG, isLongSession: false, onSuccess, onError,
    });

    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith({ kind: 'silent' });
  });

  it('reports a throw on the passcode path', async () => {
    (callApi as jest.Mock).mockRejectedValue(new Error('bridge is gone'));
    const onSuccess = jest.fn();
    const onError = jest.fn();

    await migratePasscode(globalState, {}, {
      password: PASSWORD, isLongSession: false, onSuccess, onError,
    });

    expect(onSuccess).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('answers exactly once when everything works', async () => {
    (enclave.migrateAuth as jest.Mock).mockResolvedValue({ token: 'biometric:stub' });
    const onSuccess = jest.fn();
    const onError = jest.fn();

    await migrateBiometric(globalState, {}, {
      legacyAuthConfig: CONFIG, isLongSession: false, onSuccess, onError,
    });

    expect(onError).not.toHaveBeenCalled();
    expect(onSuccess).toHaveBeenCalledWith('biometric:stub');
  });
});

describe('secret migrations after the unlock', () => {
  const TOKEN = 'passcode:stub';
  const run = getHandler('runSecretMigrations');
  const resetAuth = getHandler('resetAuth');
  let store: GlobalState;

  beforeEach(() => {
    jest.clearAllMocks();
    (callApiWithThrow as jest.Mock).mockReset().mockResolvedValue(undefined);
    (getGlobal as jest.Mock).mockImplementation(() => store);
    (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
      store = next;
    });
  });

  it('hands the token to the SDK and releases it when the run ends', async () => {
    const releaseEnclaveSession = jest.fn();
    store = makeGlobal({ apiStateVersion: 23 });

    await run(store, { releaseEnclaveSession }, { enclaveToken: TOKEN });

    expect(callApiWithThrow).toHaveBeenCalledWith('runSecretMigrations', TOKEN);
    expect(releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: TOKEN });
  });

  it('runs when the cache has no storage version yet', async () => {
    store = makeGlobal({ apiStateVersion: undefined });

    await run(store, { releaseEnclaveSession: jest.fn() }, { enclaveToken: TOKEN });

    expect(callApiWithThrow).toHaveBeenCalledWith('runSecretMigrations', TOKEN);
  });

  it('does nothing once the storage migration is finished', async () => {
    store = makeGlobal({ apiStateVersion: 24 });

    await run(store, {}, { enclaveToken: TOKEN });

    expect(callApiWithThrow).not.toHaveBeenCalled();
  });

  it('does not start while another run is going', async () => {
    store = makeGlobal({ apiStateVersion: 23 });
    let finishFirst!: NoneToVoidFunction;
    (callApiWithThrow as jest.Mock).mockReturnValueOnce(new Promise<void>((resolve) => {
      finishFirst = resolve;
    }));

    const first = run(store, { releaseEnclaveSession: jest.fn() }, { enclaveToken: TOKEN });
    await run(store, { releaseEnclaveSession: jest.fn() }, { enclaveToken: 'passcode:other' });
    finishFirst();
    await first;

    expect(callApiWithThrow).toHaveBeenCalledTimes(1);
  });

  // Adding a wallet stores the secret only after the user enters the phrase, long after the run ends
  it('leaves the session to a wallet addition until the auth flow is reset', async () => {
    const releaseEnclaveSession = jest.fn();
    (getActions as jest.Mock).mockReturnValueOnce({ releaseEnclaveSession });
    store = makeGlobal({ apiStateVersion: 23 });

    holdAccountCreationSession(TOKEN);
    await run(store, { releaseEnclaveSession }, { enclaveToken: TOKEN });

    expect(releaseEnclaveSession).not.toHaveBeenCalled();

    resetAuth(store, {});

    expect(releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: TOKEN });
  });
});

// `CreatePasswordForm` blocks a repeated submit until `onError` reopens it
describe('replacing biometrics with a passcode', () => {
  const TOKEN = 'biometric:stub';
  const disableBiometrics = getHandler('disableBiometrics');
  let store: GlobalState;

  beforeEach(() => {
    jest.clearAllMocks();
    // The app may hold a newer session by now, such as one from unlocking the app again
    store = makeGlobal({ enclaveSession: { token: 'biometric:later' } } as Partial<GlobalState>);
    (getGlobal as jest.Mock).mockImplementation(() => store);
    (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
      store = next;
    });
  });

  it.each([
    ['throws', () => (enclave.migrateAuth as jest.Mock).mockRejectedValue(new Error('Enclave failure'))],
    ['returns no session', () => (enclave.migrateAuth as jest.Mock).mockResolvedValue(undefined)],
  ])('reports the failure when the migration %s', async (_, mockMigration) => {
    mockMigration();
    const onError = jest.fn();

    await disableBiometrics(store, {}, { enclaveToken: TOKEN, newPassword: PASSWORD, onError });

    expect(onError).toHaveBeenCalledTimes(1);
    expect(store.biometrics.error).toBe('Failed to create password');
  });

  it('keeps the form closed after a successful migration', async () => {
    (enclave.migrateAuth as jest.Mock).mockResolvedValue({ token: 'passcode:stub' });
    const onError = jest.fn();

    await disableBiometrics(
      store, { releaseEnclaveSession: jest.fn() }, { enclaveToken: TOKEN, newPassword: PASSWORD, onError },
    );

    expect(enclave.migrateAuth).toHaveBeenCalledWith(TOKEN, 'passcode', PASSWORD, true);
    expect(onError).not.toHaveBeenCalled();
    expect(store.authTypes).toEqual(['passcode']);
  });
});

it('keeps Settings open when the switch asks for it', async () => {
  const closeSettings = jest.fn();
  (getActions as jest.Mock).mockReturnValue({ closeSettings });
  let store = makeGlobal({ currentAccountId: ACCOUNT_ID, byAccountId: {}, areSettingsOpen: true });
  (getGlobal as jest.Mock).mockImplementation(() => store);
  (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
    store = next;
  });

  await switchAccount(store, '1-ton-mainnet', undefined, true);

  expect(store.currentAccountId).toBe('1-ton-mainnet');
  expect(closeSettings).not.toHaveBeenCalled();
});

it('keeps the account of the switch that started last', async () => {
  let finishFirstActivation!: NoneToVoidFunction;
  (getActions as jest.Mock).mockReturnValue({ closeSettings: jest.fn() });
  let store = makeGlobal({ currentAccountId: ACCOUNT_ID, byAccountId: {} });
  (getGlobal as jest.Mock).mockImplementation(() => store);
  (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
    store = next;
  });
  (callApiWithThrow as jest.Mock).mockImplementationOnce(() => new Promise<void>((resolve) => {
    finishFirstActivation = resolve;
  }));

  const firstSwitch = switchAccount(store, '1-ton-mainnet');
  const switchId = await switchAccount(store, '2-ton-mainnet');
  finishFirstActivation();
  const supersededSwitchId = await firstSwitch;

  expect(store.currentAccountId).toBe('2-ton-mainnet');
  expect(getIsAccountSwitchCurrent(switchId)).toBe(true);
  expect(getIsAccountSwitchCurrent(supersededSwitchId)).toBe(false);
});

it('keeps the previous switch current when a request for the same account arrives', async () => {
  (getActions as jest.Mock).mockReturnValue({ closeSettings: jest.fn() });
  let store = makeGlobal({ currentAccountId: ACCOUNT_ID, byAccountId: {} });
  (getGlobal as jest.Mock).mockImplementation(() => store);
  (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
    store = next;
  });
  const switchId = await switchAccount(store, '1-ton-mainnet');
  (callApiWithThrow as jest.Mock).mockClear();

  const sameAccountSwitchId = await switchAccount(store, '1-ton-mainnet', selectCurrentNetwork(store));

  expect(getIsAccountSwitchCurrent(switchId)).toBe(true);
  expect(getIsAccountSwitchCurrent(sameAccountSwitchId)).toBe(true);
  expect(callApiWithThrow).not.toHaveBeenCalled();
});

it('returns to the current account when its request arrives during another switch', async () => {
  let finishFirstActivation!: NoneToVoidFunction;
  (getActions as jest.Mock).mockReturnValue({ closeSettings: jest.fn(), changeNetwork: jest.fn() });
  let store = makeGlobal({ currentAccountId: ACCOUNT_ID, byAccountId: {} });
  (getGlobal as jest.Mock).mockImplementation(() => store);
  (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
    store = next;
  });
  (callApiWithThrow as jest.Mock).mockClear();
  (callApiWithThrow as jest.Mock).mockImplementationOnce(() => new Promise<void>((resolve) => {
    finishFirstActivation = resolve;
  }));

  const firstSwitch = switchAccount(store, '1-ton-mainnet');
  await switchAccount(store, ACCOUNT_ID, selectCurrentNetwork(store));
  finishFirstActivation();
  await firstSwitch;

  expect(callApiWithThrow).toHaveBeenLastCalledWith('activateAccount', ACCOUNT_ID, expect.anything());
  expect(store.currentAccountId).toBe(ACCOUNT_ID);
});

it('closes Settings when switching accounts by default', async () => {
  const closeSettings = jest.fn();
  (getActions as jest.Mock).mockReturnValue({ closeSettings });
  let store = makeGlobal({ currentAccountId: ACCOUNT_ID, byAccountId: {}, areSettingsOpen: true });
  (getGlobal as jest.Mock).mockImplementation(() => store);
  (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
    store = next;
  });

  await switchAccount(store, '1-ton-mainnet');

  expect(store.currentAccountId).toBe('1-ton-mainnet');
  expect(closeSettings).toHaveBeenCalledTimes(1);
});

describe('account of the card carousel', () => {
  const SECOND_ID = '1-ton-mainnet';
  const THIRD_ID = '2-ton-mainnet';
  const WALLET = { title: 'Wallet', type: 'mnemonic', byChain: { ton: { address: 'ton-address' } } };

  let store: GlobalState;

  function deferActivation() {
    let finishActivation!: NoneToVoidFunction;

    (callApiWithThrow as jest.Mock).mockImplementationOnce(() => new Promise<void>((resolve) => {
      finishActivation = resolve;
    }));

    return () => finishActivation();
  }

  const showCardAccount = getHandler('showCardAccount');

  function showCard(accountId: string) {
    store = showCardAccount(store, {}, { accountId }) as GlobalState;
  }

  function getActivatedAccountIds() {
    return (callApiWithThrow as jest.Mock).mock.calls
      .filter(([method]) => method === 'activateAccount')
      .map(([, accountId]) => accountId);
  }

  beforeEach(() => {
    (callApiWithThrow as jest.Mock).mockReset();
    (getActions as jest.Mock).mockReturnValue({ closeSettings: jest.fn() });
    store = makeGlobal({
      currentAccountId: ACCOUNT_ID,
      byAccountId: {},
      accounts: { byId: { [ACCOUNT_ID]: WALLET, [SECOND_ID]: WALLET, [THIRD_ID]: WALLET } },
      currentDappTransfer: { state: TransferState.None },
      currentDappSignData: { state: SignDataState.None },
      currentWalletConnectPay: { state: WalletConnectPayState.None },
    } as unknown as Partial<GlobalState>);
    (getGlobal as jest.Mock).mockImplementation(() => store);
    (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
      store = next;
    });
  });

  it('switches to the settled card and stops showing it as pending', async () => {
    showCard(SECOND_ID);

    expect(selectIsCardAccountPending(store)).toBe(true);

    await switchToCardAccount(store, SECOND_ID);

    expect(store.currentAccountId).toBe(SECOND_ID);
    expect(store.shownCardAccountId).toBeUndefined();
    expect(selectIsCardAccountPending(store)).toBe(false);
  });

  it('runs one switch at a time and ends with the last settled card', async () => {
    const finishFirstActivation = deferActivation();
    const firstSwitch = switchToCardAccount(store, SECOND_ID);

    await switchToCardAccount(store, THIRD_ID);

    expect(getActivatedAccountIds()).toEqual([SECOND_ID]);

    finishFirstActivation();
    await firstSwitch;

    expect(getActivatedAccountIds()).toEqual([SECOND_ID, THIRD_ID]);
    expect(store.currentAccountId).toBe(THIRD_ID);
  });

  it('returns to the original account when the card comes back during a switch', async () => {
    const finishFirstActivation = deferActivation();
    const firstSwitch = switchToCardAccount(store, SECOND_ID);

    await switchToCardAccount(store, ACCOUNT_ID);
    finishFirstActivation();
    await firstSwitch;

    expect(getActivatedAccountIds()).toEqual([SECOND_ID, ACCOUNT_ID]);
    expect(store.currentAccountId).toBe(ACCOUNT_ID);
  });

  it('does not leave the account while a dapp request is open', async () => {
    store = { ...store, dappConnectRequest: { state: 0 } } as GlobalState;

    await switchToCardAccount(store, SECOND_ID);

    expect(getActivatedAccountIds()).toEqual([]);
    expect(store.currentAccountId).toBe(ACCOUNT_ID);
    expect(store.shownCardAccountId).toBeUndefined();
  });

  it('stops the queued switches when a dapp request opens', async () => {
    const finishFirstActivation = deferActivation();
    const firstSwitch = switchToCardAccount(store, SECOND_ID);

    await switchToCardAccount(store, THIRD_ID);
    store = { ...store, dappConnectRequest: { state: 0 } } as GlobalState;
    finishFirstActivation();
    await firstSwitch;

    expect(getActivatedAccountIds()).toEqual([SECOND_ID]);
    expect(store.currentAccountId).toBe(SECOND_ID);
    expect(store.shownCardAccountId).toBeUndefined();
  });

  it('keeps an account that another flow has activated during the gesture', async () => {
    showCard(SECOND_ID);
    store = { ...store, currentAccountId: THIRD_ID };

    await switchToCardAccount(store, SECOND_ID);

    expect(getActivatedAccountIds()).toEqual([]);
    expect(store.currentAccountId).toBe(THIRD_ID);
    expect(store.shownCardAccountId).toBeUndefined();
  });

  it('yields to an account that another flow activates during a switch', async () => {
    const finishFirstActivation = deferActivation();
    const firstSwitch = switchToCardAccount(store, SECOND_ID);

    await switchAccount(store, THIRD_ID);
    finishFirstActivation();
    await firstSwitch;

    expect(store.currentAccountId).toBe(THIRD_ID);
    expect(store.shownCardAccountId).toBeUndefined();
  });

  it('keeps the card of a new gesture when the queue ends', async () => {
    const finishFirstActivation = deferActivation();
    const firstSwitch = switchToCardAccount(store, SECOND_ID);

    showCard(THIRD_ID);
    finishFirstActivation();
    await firstSwitch;

    expect(store.currentAccountId).toBe(SECOND_ID);
    expect(store.shownCardAccountId).toBe(THIRD_ID);

    await switchToCardAccount(store, THIRD_ID);

    expect(store.currentAccountId).toBe(THIRD_ID);
    expect(store.shownCardAccountId).toBeUndefined();
  });
});

describe('saving a view wallet', () => {
  const saveTemporaryAccount = getHandler('saveTemporaryAccount');

  it('drops a search suspended under the wallet, which stays on screen', () => {
    const VIEW_ID = '1-ton-mainnet';
    const store = makeGlobal({
      currentAccountId: ACCOUNT_ID,
      currentTemporaryViewAccountId: VIEW_ID,
      accounts: { byId: { [VIEW_ID]: { title: 'View', type: 'view', byChain: {}, isTemporary: true } } },
      byAccountId: {},
      search: { isOpen: false, query: 'wallet', suspendedAt: 1 },
    } as Partial<GlobalState>);
    const actions = { showToast: jest.fn() };

    saveTemporaryAccount(store, actions);

    const saved = (setGlobal as jest.Mock).mock.lastCall![0] as GlobalState;
    expect(saved.currentAccountId).toBe(VIEW_ID);
    expect(saved.search).toBeUndefined();
  });
});

describe('importing another version of a wallet', () => {
  const importAccountByVersion = getHandler('importAccountByVersion');
  const ACCOUNT_ID = '1-ton-mainnet';
  const VERSION_ID = '2-ton-mainnet';

  afterEach(() => {
    // A view wallet never reaches the queued rejection, which would otherwise fail a later test
    (enclave.duplicateSecret as jest.Mock).mockReset();
  });

  async function importVersionOf(type: AccountType) {
    let store = makeGlobal({
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { title: 'Wallet', type, byChain: { ton: { address: 'wallet-address' } } } } },
      byAccountId: {},
    } as Partial<GlobalState>);
    (getGlobal as jest.Mock).mockImplementation(() => store);
    (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
      store = next;
    });
    const showError = jest.fn();
    (getActions as jest.Mock).mockReturnValue({ showError });
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce({
      isNew: true,
      accountId: VERSION_ID,
      byChain: { ton: { address: 'v4-address' } },
    });
    // Like the real enclave, which holds no secret for a view or Ledger wallet
    (enclave.duplicateSecret as jest.Mock).mockRejectedValueOnce(new Error('Enclave: no secret'));

    await importAccountByVersion(store, { showError }, {
      version: 'v4R2',
    });

    return { store, showError };
  }

  it('switches to another version of a view wallet', async () => {
    const { store, showError } = await importVersionOf('view');

    expect(showError).not.toHaveBeenCalled();
    expect(store.currentAccountId).toBe(VERSION_ID);
    expect(store.accounts!.byId[VERSION_ID]).toMatchObject({ title: 'Wallet v4R2', type: 'view' });
  });

  it('does not add another version of a Ledger wallet', async () => {
    const { store, showError } = await importVersionOf('hardware');

    expect(showError).toHaveBeenCalled();
    expect(store.accounts!.byId[VERSION_ID]).toBeUndefined();
  });
});

describe('a wallet without a secret under a reused ID', () => {
  const importViewAccount = getHandler('importViewAccount');
  const createHardwareAccounts = getHandler('createHardwareAccounts');
  const addHardwareAccounts = getHandler('addHardwareAccounts');
  const importAccountByVersion = getHandler('importAccountByVersion');
  const saveTemporaryAccount = getHandler('saveTemporaryAccount');
  let store: GlobalState;
  let storedSecretIds: Set<string>;
  let hasAppearedWithSecret: boolean;

  beforeEach(() => {
    storedSecretIds = new Set([ACCOUNT_ID, REUSED_ACCOUNT_ID]);
    jest.mocked(enclave.prepareSecretRemovals).mockResolvedValueOnce([REUSED_ACCOUNT_ID]);
    (callApi as jest.Mock).mockImplementation((name: string) => {
      if (name !== 'fetchStoredAccountIds') return Promise.resolve(true);

      return Promise.resolve({ accountIds: [ACCOUNT_ID, REUSED_ACCOUNT_ID], withoutSecretIds: [REUSED_ACCOUNT_ID] });
    });
    hasAppearedWithSecret = false;
    (enclave.removeSecret as jest.Mock).mockReset().mockImplementation((id: string) => {
      storedSecretIds.delete(id);
      return Promise.resolve();
    });
    (getGlobal as jest.Mock).mockImplementation(() => store);
    (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
      if (next.accounts?.byId[REUSED_ACCOUNT_ID] && storedSecretIds.has(REUSED_ACCOUNT_ID)) {
        hasAppearedWithSecret = true;
      }

      store = next;
    });
  });

  function makeActions() {
    const actions: AnyLiteral = {
      showError: jest.fn(),
      afterSignIn: jest.fn(),
      closeAddAccountModal: jest.fn(),
      showToast: jest.fn(),
      closeSettings: jest.fn(),
    };
    actions.addHardwareAccounts = (payload: AnyLiteral) => addHardwareAccounts(store, actions, payload);
    return actions;
  }

  it('removes the secret before a view wallet is added', async () => {
    store = makeGlobal({ currentAccountId: ACCOUNT_ID, byAccountId: {} });
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce({
      accountId: REUSED_ACCOUNT_ID, byChain: { ton: { address: REUSED_ACCOUNT_ADDRESS } },
    });

    await importViewAccount(store, makeActions(), { addressByChain: { ton: REUSED_ACCOUNT_ADDRESS } });

    expect(callApiWithThrow).toHaveBeenCalledWith(
      'importViewAccount', 'mainnet', { ton: REUSED_ACCOUNT_ADDRESS }, undefined, undefined, [ACCOUNT_ID],
    );
    expect(store.accounts!.byId[REUSED_ACCOUNT_ID]).toMatchObject({ type: 'view' });
    expect([...storedSecretIds]).toEqual([ACCOUNT_ID]);
    expect(hasAppearedWithSecret).toBe(false);
  });

  it('removes the secret before a Ledger wallet is added', async () => {
    store = makeGlobal({
      currentAccountId: ACCOUNT_ID,
      byAccountId: {},
      auth: { hardwareSelectedIndices: [0] },
      hardware: { chain: 'ton', hardwareWallets: [{ wallet: { address: REUSED_ACCOUNT_ADDRESS, index: 0 } }] },
    } as Partial<GlobalState>);
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce({
      accountId: REUSED_ACCOUNT_ID, byChain: { ton: { address: REUSED_ACCOUNT_ADDRESS } },
    });

    await createHardwareAccounts(store, makeActions());

    expect(store.accounts!.byId[REUSED_ACCOUNT_ID]).toMatchObject({ type: 'hardware' });
    expect([...storedSecretIds]).toEqual([ACCOUNT_ID]);
    expect(hasAppearedWithSecret).toBe(false);
  });

  it('removes the secret before another version of a view wallet is added', async () => {
    store = makeGlobal({
      currentAccountId: ACCOUNT_ID,
      accounts: { byId: { [ACCOUNT_ID]: { title: 'Wallet', type: 'view', byChain: { ton: { address: 'v5' } } } } },
      byAccountId: {},
    } as Partial<GlobalState>);
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce({
      isNew: true, accountId: REUSED_ACCOUNT_ID, byChain: { ton: { address: REUSED_ACCOUNT_ADDRESS } },
    });

    await importAccountByVersion(store, makeActions(), { version: 'v4R2' });

    expect(store.accounts!.byId[REUSED_ACCOUNT_ID]).toMatchObject({ type: 'view' });
    expect([...storedSecretIds]).toEqual([ACCOUNT_ID]);
    expect(hasAppearedWithSecret).toBe(false);
  });

  it('removes the secret of a view wallet opened from search once the wallet is saved', async () => {
    store = makeGlobal({
      currentAccountId: ACCOUNT_ID,
      currentTemporaryViewAccountId: REUSED_ACCOUNT_ID,
      accounts: { byId: { [REUSED_ACCOUNT_ID]: { title: 'View', type: 'view', byChain: {}, isTemporary: true } } },
      byAccountId: {},
    } as Partial<GlobalState>);

    await saveTemporaryAccount(store, makeActions());

    expect(store.accounts!.byId[REUSED_ACCOUNT_ID].isTemporary).toBeUndefined();
    expect([...storedSecretIds]).toEqual([ACCOUNT_ID]);
  });
});

describe('an ID of a removed wallet', () => {
  const createAccount = getHandler('createAccount');

  it('takes nothing from it when the SDK gives it to an imported wallet', async () => {
    let store = makeGlobal({
      auth: { method: 'importMnemonic', mnemonic: MNEMONIC },
      enclaveSession: { token: 'passcode:aa' },
      currentAccountId: REUSED_ACCOUNT_ID,
      byAccountId: { [ACCOUNT_ID]: {}, [REUSED_ACCOUNT_ID]: { currentTokenId: 'old' } },
      settings: { isTestnet: false, byAccountId: { [REUSED_ACCOUNT_ID]: { alwaysHiddenItemIds: ['old'] } } },
    } as unknown as Partial<GlobalState>);
    store.accounts!.byId[REUSED_ACCOUNT_ID] = { type: 'mnemonic', byChain: { ton: { address: 'removed-address' } } };
    (getGlobal as jest.Mock).mockImplementation(() => store);
    (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
      store = next;
    });
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce([
      { accountId: REUSED_ACCOUNT_ID, byChain: { ton: { address: REUSED_ACCOUNT_ADDRESS } } },
    ]);

    await createAccount(store, { showError: jest.fn() });

    expect(Object.keys(store.accounts!.byId)).toEqual([ACCOUNT_ID]);
    expect(store.byAccountId).toEqual({ [ACCOUNT_ID]: {} });
    expect(store.settings.byAccountId).toEqual({});
    expect(store.currentAccountId).toBe(ACCOUNT_ID);
    expect(store.auth.accounts![0].byChain.ton!.address).toBe(REUSED_ACCOUNT_ADDRESS);
  });
});

describe('wallet changes on a full disk', () => {
  const FULL_DISK_ERROR = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
  const WALLET_FILE_ERROR = new Error(
    'Error invoking remote method \'write-wallet-storage\': Error: WalletStorage: damaged',
  );
  const PRIVATE_KEY = 'a'.repeat(64);
  const SUBWALLET_GROUP = { byChain: { ton: { wallet: { address: 'subwallet-address' } } } };
  const createAccount = getHandler('createAccount');
  const createHardwareAccounts = getHandler('createHardwareAccounts');
  const importViewAccount = getHandler('importViewAccount');
  const openTemporaryViewAccount = getHandler('openTemporaryViewAccount');
  const runSecretMigrations = getHandler('runSecretMigrations');
  const derivedWalletHandlers = Object.fromEntries(
    ['importAccountByVersion', 'createSubWallet', 'addSubWallet', 'addAllFoundSubwallets']
      .map((name) => [name, getHandler(name)]),
  );
  const authSetupHandlers = Object.fromEntries(
    ['createPassword', 'setupBiometricAuth'].map((name) => [name, getHandler(name)]),
  );
  const enableBiometrics = getHandler('enableBiometrics');
  const disableBiometrics = getHandler('disableBiometrics');
  let store: GlobalState;

  beforeEach(() => {
    jest.clearAllMocks();
    (callApiWithThrow as jest.Mock).mockReset().mockResolvedValue(undefined);
    store = makeGlobal({});
    (getGlobal as jest.Mock).mockImplementation(() => store);
    (setGlobal as jest.Mock).mockImplementation((next: GlobalState) => {
      store = next;
    });
  });

  it('keeps the current account and names the full disk when the next one cannot be activated', async () => {
    const showError = jest.fn();
    (getActions as jest.Mock).mockReturnValue({ showError, closeSettings: jest.fn() });
    store = makeGlobal({ currentAccountId: ACCOUNT_ID, byAccountId: {} });
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(FULL_DISK_ERROR);

    const switchId = await switchAccount(store, '1-ton-mainnet');

    expect(store.currentAccountId).toBe(ACCOUNT_ID);
    expect(getIsAccountSwitchCurrent(switchId)).toBe(false);
    expect(showError).toHaveBeenCalledWith({ error: '$wallet_storage_full' });
  });

  it('names the full disk when the secret of an imported wallet cannot be saved', async () => {
    store = makeGlobal({
      auth: { method: 'importMnemonic', mnemonic: MNEMONIC },
      enclaveSession: { token: 'passcode:aa' },
    } as unknown as Partial<GlobalState>);
    (callApiWithThrow as jest.Mock).mockResolvedValueOnce([{ accountId: '1-ton-mainnet', byChain: {} }]);
    (enclave.importSecret as jest.Mock).mockRejectedValueOnce(FULL_DISK_ERROR);
    const actions = { showError: jest.fn() };

    await createAccount(store, actions);

    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_storage_full' });
    expect(store.auth.isLoading).toBeUndefined();
  });

  it.each([
    ['secret words', MNEMONIC, 'importMnemonic'],
    ['private key', [PRIVATE_KEY], 'importPrivateKey'],
  ])('keeps the import screen and names the full disk when a wallet from %s cannot be saved', async (
    _, mnemonic, method,
  ) => {
    store = makeGlobal({
      auth: { method: 'importMnemonic', mnemonic, state: AuthState.importWallet, isLoading: true },
      accounts: { ...makeGlobal({}).accounts!, isLoading: true },
      enclaveSession: { token: 'passcode:aa' },
    } as unknown as Partial<GlobalState>);
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(FULL_DISK_ERROR);
    const actions = { showError: jest.fn() };

    await createAccount(store, actions);

    expect((callApiWithThrow as jest.Mock).mock.calls[0][0]).toBe(method);
    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_storage_full' });
    expect(enclave.importSecret).not.toHaveBeenCalled();
    expect(store.auth.state).toBe(AuthState.importWallet);
    expect(store.auth.isLoading).toBeUndefined();
    expect(store.accounts!.isLoading).toBeUndefined();
    expect(Object.keys(store.accounts!.byId)).toEqual([ACCOUNT_ID]);
  });

  it.each([
    ['importAccountByVersion', { version: 'v4R2' }],
    ['createSubWallet', { enclaveToken: 'passcode:aa' }],
    ['addSubWallet', { group: SUBWALLET_GROUP }],
    ['addAllFoundSubwallets', { foundSubwallets: [SUBWALLET_GROUP] }],
  ])('keeps the current wallet and names the full disk when %s cannot save a wallet', async (name, payload) => {
    store = makeGlobal({ currentAccountId: ACCOUNT_ID, byAccountId: {} });
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(FULL_DISK_ERROR);
    const actions = { showError: jest.fn(), switchAccount: jest.fn(), releaseEnclaveSession: jest.fn() };
    (getActions as jest.Mock).mockReturnValue(actions);

    await derivedWalletHandlers[name](store, actions, payload);

    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_storage_full' });
    expect(enclave.duplicateSecret).not.toHaveBeenCalled();
    expect(actions.switchAccount).not.toHaveBeenCalled();
    expect(store.currentAccountId).toBe(ACCOUNT_ID);
    expect(Object.keys(store.accounts!.byId)).toEqual([ACCOUNT_ID]);
  });

  it('asks for a restart when the wallet file fails while a wallet from secret words is saved', async () => {
    store = makeGlobal({
      auth: { method: 'importMnemonic', mnemonic: MNEMONIC, state: AuthState.importWallet, isLoading: true },
      enclaveSession: { token: 'passcode:aa' },
    } as unknown as Partial<GlobalState>);
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(WALLET_FILE_ERROR);
    const actions = { showError: jest.fn() };

    await createAccount(store, actions);

    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_save_unavailable' });
    expect(store.auth.state).toBe(AuthState.importWallet);
  });

  it.each([
    ['importAccountByVersion', { version: 'v4R2' }],
    ['createSubWallet', { enclaveToken: 'passcode:aa' }],
    ['addSubWallet', { group: SUBWALLET_GROUP }],
    ['addAllFoundSubwallets', { foundSubwallets: [SUBWALLET_GROUP] }],
  ])('asks for a restart when the wallet file fails while %s saves a wallet', async (name, payload) => {
    store = makeGlobal({ currentAccountId: ACCOUNT_ID, byAccountId: {} });
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(WALLET_FILE_ERROR);
    const actions = { showError: jest.fn(), switchAccount: jest.fn(), releaseEnclaveSession: jest.fn() };
    (getActions as jest.Mock).mockReturnValue(actions);

    await derivedWalletHandlers[name](store, actions, payload);

    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_save_unavailable' });
    expect(Object.keys(store.accounts!.byId)).toEqual([ACCOUNT_ID]);
  });

  it('names the full disk when a view wallet cannot be saved', async () => {
    store = makeGlobal({ currentAccountId: ACCOUNT_ID });
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(FULL_DISK_ERROR);
    const actions = { showError: jest.fn(), closeSettings: jest.fn() };

    await importViewAccount(store, actions, { addressByChain: { ton: 'view-address' } });

    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_storage_full' });
    expect(store.accounts!.isLoading).toBeUndefined();
    expect(store.currentAccountId).toBe(ACCOUNT_ID);
    expect(Object.keys(store.accounts!.byId)).toEqual([ACCOUNT_ID]);
  });

  it('returns to search and names the full disk when a wallet from it cannot be opened', async () => {
    store = makeGlobal({ currentAccountId: ACCOUNT_ID });
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(FULL_DISK_ERROR);
    const actions = { showError: jest.fn(), resumeSearch: jest.fn() };

    await openTemporaryViewAccount(store, actions, { addressByChain: { ton: 'preview-address' } });

    expect(callApiWithThrow).toHaveBeenCalledWith(
      'importViewAccount', 'mainnet', { ton: 'preview-address' }, true, true, [ACCOUNT_ID],
    );
    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_storage_full' });
    expect(actions.resumeSearch).toHaveBeenCalled();
    expect(store.currentTemporaryViewAccountId).toBeUndefined();
    expect(Object.keys(store.accounts!.byId)).toEqual([ACCOUNT_ID]);
  });

  it.each([
    [FULL_DISK_ERROR, { error: '$wallet_storage_full' }],
    [new Error('Lost reply'), undefined],
  ])('reports only a full disk when the secret migration fails: %s', async (error, shownError) => {
    store = makeGlobal({ apiStateVersion: 23 });
    (callApiWithThrow as jest.Mock).mockRejectedValueOnce(error);
    const actions = { showError: jest.fn(), releaseEnclaveSession: jest.fn() };

    await runSecretMigrations(store, actions, { enclaveToken: 'passcode:aa' });

    expect(actions.showError.mock.calls).toEqual(shownError ? [[shownError]] : []);
    expect(actions.releaseEnclaveSession).toHaveBeenCalledWith({ enclaveToken: 'passcode:aa' });
  });

  it.each([
    ['createPassword', { password: PASSWORD }],
    ['setupBiometricAuth', undefined],
  ])('names the full disk when %s cannot save the protection of a new wallet', async (name, payload) => {
    (enclave.hasProvisionedAuth as jest.Mock).mockResolvedValue(false);
    (enclave.isAuthProvisioned as jest.Mock).mockResolvedValue(false);
    (enclave.setupAuth as jest.Mock).mockRejectedValueOnce(FULL_DISK_ERROR);
    const actions = { createAccount: jest.fn() };

    await authSetupHandlers[name](store, actions, payload);

    expect(actions.createAccount).not.toHaveBeenCalled();
    expect(store.auth.error).toBe('$wallet_storage_full');
    expect(store.auth.isLoading).toBe(false);
  });

  it.each([
    ['createPassword', { password: PASSWORD }],
    ['setupBiometricAuth', undefined],
  ])('names the full disk when %s cannot check the protection of the existing wallets', async (name, payload) => {
    (enclave.hasProvisionedAuth as jest.Mock).mockResolvedValueOnce(true);
    (enclave.hasStoredSecrets as jest.Mock).mockResolvedValueOnce(true);
    (enclave.isAuthProvisioned as jest.Mock).mockResolvedValueOnce(true);
    (enclave.authorizeOrThrow as jest.Mock).mockRejectedValueOnce(FULL_DISK_ERROR);
    const actions = { createAccount: jest.fn() };

    await authSetupHandlers[name](store, actions, payload);

    expect(actions.createAccount).not.toHaveBeenCalled();
    expect(store.auth.error).toBe('$wallet_storage_full');
  });

  it.each([
    ['createPassword', 'unavailable', { password: PASSWORD }],
    ['setupBiometricAuth', 'unavailable', undefined],
    ['createPassword', 'damaged', { password: PASSWORD }],
    ['setupBiometricAuth', 'damaged', undefined],
  ])('asks for a restart when %s finds the wallet file %s while it checks the existing protection', async (
    name, failure, payload,
  ) => {
    (enclave.hasProvisionedAuth as jest.Mock).mockResolvedValueOnce(true);
    (enclave.hasStoredSecrets as jest.Mock).mockResolvedValueOnce(true);
    (enclave.isAuthProvisioned as jest.Mock).mockResolvedValueOnce(true);
    (enclave.authorizeOrThrow as jest.Mock).mockRejectedValueOnce(
      new Error(`Error invoking remote method 'read-wallet-storage': Error: WalletStorage: ${failure}`),
    );
    const actions = { createAccount: jest.fn() };

    await authSetupHandlers[name](store, actions, payload);

    expect(actions.createAccount).not.toHaveBeenCalled();
    expect(store.auth.error).toBe('$wallet_save_unavailable');
  });

  it('keeps biometrics off and names the full disk when they cannot be turned on', async () => {
    store = makeGlobal({ authTypes: ['passcode'], enclaveSession: { token: 'passcode:aa' } } as Partial<GlobalState>);
    (enclave.migrateAuth as jest.Mock).mockRejectedValueOnce(FULL_DISK_ERROR);

    await enableBiometrics(store, { releaseEnclaveSession: jest.fn() });

    expect(store.biometrics.error).toBe('$wallet_storage_full');
    expect(store.authTypes).toEqual(['passcode']);
  });

  it.each([
    [FULL_DISK_ERROR, '$wallet_storage_full'],
    [new Error('Keychain is locked'), 'Failed to disable biometrics.'],
  ])('keeps biometrics on and reports why they cannot be turned off: %s', async (error, shownError) => {
    store = makeGlobal({
      authTypes: ['passcode', 'biometric'], enclaveSession: { token: 'biometric:aa' },
    } as Partial<GlobalState>);
    (enclave.removeAuth as jest.Mock).mockRejectedValueOnce(error);
    const actions = { showError: jest.fn() };

    await disableBiometrics(store, actions, { enclaveToken: 'passcode:aa' });

    expect(actions.showError).toHaveBeenCalledWith({ error: shownError });
    expect(store.authTypes).toEqual(['passcode', 'biometric']);
  });

  it.each([
    [FULL_DISK_ERROR, '$wallet_storage_full'],
    [new Error('Keychain is locked'), 'Failed to create password'],
  ])('keeps biometrics on and says why the password replacing them was not saved: %s', async (error, shownError) => {
    store = makeGlobal({ authTypes: ['biometric'], enclaveSession: { token: 'biometric:aa' } } as Partial<GlobalState>);
    (enclave.migrateAuth as jest.Mock).mockRejectedValueOnce(error);
    const onError = jest.fn();

    await disableBiometrics(
      store, { releaseEnclaveSession: jest.fn() }, { enclaveToken: 'biometric:aa', newPassword: PASSWORD, onError },
    );

    expect(store.biometrics.error).toBe(shownError);
    expect(store.authTypes).toEqual(['biometric']);
    expect(onError).toHaveBeenCalled();
  });

  it('reports a Ledger import that the SDK did not complete instead of a success', async () => {
    store = makeGlobal({
      auth: { hardwareSelectedIndices: [0] },
      hardware: { chain: 'ton', hardwareWallets: [{ wallet: { index: 0, address: 'ledger-address' }, driver: 'HID' }] },
    } as unknown as Partial<GlobalState>);
    (callApi as jest.Mock).mockResolvedValue(undefined);
    (callApiWithThrow as jest.Mock).mockRejectedValue(new Error('database or disk is full'));
    const actions = { showError: jest.fn(), addHardwareAccounts: jest.fn() };

    await createHardwareAccounts(store, actions);

    expect(actions.addHardwareAccounts).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_storage_full' });
  });

  it.each(['damaged', 'unavailable'])('asks for a restart when the wallet file turns out %s', async (reason) => {
    store = makeGlobal({
      auth: { hardwareSelectedIndices: [0] },
      hardware: { chain: 'ton', hardwareWallets: [{ wallet: { index: 0, address: 'ledger-address' }, driver: 'HID' }] },
    } as unknown as Partial<GlobalState>);
    (callApi as jest.Mock).mockResolvedValue(undefined);
    (callApiWithThrow as jest.Mock).mockRejectedValue(
      new Error(`Error invoking remote method 'write-wallet-storage': Error: WalletStorage: ${reason}`),
    );
    const actions = { showError: jest.fn(), addHardwareAccounts: jest.fn() };

    await createHardwareAccounts(store, actions);

    expect(actions.addHardwareAccounts).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_save_unavailable' });
  });

  it('shows the Ledger account that was saved before the next one failed', async () => {
    const first = { index: 0, address: 'first-address' };
    store = makeGlobal({
      auth: { hardwareSelectedIndices: [0, 1] },
      hardware: {
        chain: 'ton',
        hardwareWallets: [{ wallet: first, driver: 'HID' }, { wallet: { index: 1, address: 'second' }, driver: 'HID' }],
      },
    } as unknown as Partial<GlobalState>);
    (callApi as jest.Mock).mockResolvedValue(undefined);
    (callApiWithThrow as jest.Mock)
      .mockResolvedValueOnce({ accountId: '0-mainnet', byChain: { ton: first } })
      .mockRejectedValueOnce(new Error('database or disk is full'));
    const actions = { showError: jest.fn(), addHardwareAccounts: jest.fn() };

    await createHardwareAccounts(store, actions);

    expect(actions.addHardwareAccounts).toHaveBeenCalledWith({
      accounts: [{ accountId: '0-mainnet', byChain: { ton: first } }],
    });
    expect(actions.showError).toHaveBeenCalledWith({ error: '$wallet_storage_full' });
  });
});
