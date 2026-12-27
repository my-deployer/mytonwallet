import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getGlobal, setGlobal } from '../../global';

import { APP_PRIVACY_POLICY_URL, APP_TERMS_OF_USE_URL, BASE_URL } from '../../config';
import * as walletStorage from '../../util/electronWalletStorage';
import { pause } from '../../util/schedulers';
import * as environment from '../../util/windowEnvironment';
import { waitForCondition } from '../../../tests/util/async';

import AuthStart from './AuthStart';

const mockCreateWallet = jest.fn();
const mockImportWallet = jest.fn();

jest.mock('../../util/windowEnvironment', () => ({
  ...jest.requireActual('../../util/windowEnvironment'),
  __esModule: true,
  IS_NEW_WALLET_CREATION_HIDDEN: false,
}));
jest.mock('../../global', () => ({
  ...jest.requireActual('../../global'),
  getActions: () => ({
    startCreatingWallet: mockCreateWallet,
    openAuthImportWalletModal: mockImportWallet,
  }),
}));
jest.mock('./WelcomeParticles', () => () => undefined);

const SAVED_WALLET = {
  status: 'found',
  hash: 'f'.repeat(64),
  snapshot: {
    origin: new URL(BASE_URL).origin,
    sdk: {
      accounts: JSON.stringify({ '0-mainnet': { type: 'view', byChain: { ton: { address: 'view-address' } } } }),
      stateVersion: '23',
    },
    enclave: {},
    local: {},
    lostKeys: { sdk: [], enclave: [] },
  },
} as const;
const OPEN_SAVED_WALLETS = 'Open Saved Wallets';

function setupDesktopShell(otherProfile: unknown = SAVED_WALLET) {
  jest.replaceProperty(environment, 'IS_ELECTRON', true);
  jest.spyOn(walletStorage, 'getIsWalletStorageActive').mockReturnValue(true);

  const api = {
    openWalletStorage: jest.fn(),
    readWalletStorage: jest.fn().mockResolvedValue({}),
    writeWalletStorage: jest.fn().mockResolvedValue(undefined),
    confirmWalletStorageReady: jest.fn(),
    removeDamagedWalletStorage: jest.fn(),
    readOtherProfileStorage: jest.fn().mockResolvedValue(otherProfile),
    clearOtherProfileWalletCopy: jest.fn().mockResolvedValue(false),
  };
  window.electron = api;

  return api;
}

function setEnabledFeatures(enabledFeatures?: string[]) {
  const global = getGlobal();
  setGlobal({ ...global, restrictions: { ...global.restrictions, enabledFeatures } });
}

function findButton(root: HTMLElement, text: string) {
  return Array.from(root.querySelectorAll('button')).find((button) => button.textContent === text);
}

describe('My Wallet welcome', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    jest.clearAllMocks();
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
    window.electron = undefined;
    jest.restoreAllMocks();
  });

  async function render(isLoading = false) {
    const global = getGlobal();
    setGlobal({ ...global, auth: { ...global.auth, isLoading } });
    TeactDOM.render(<AuthStart isActive />, root);
    await pause(50);
    return Array.from(root.querySelectorAll('button'));
  }

  it('opens both flows immediately and displays the brand legal links without a checkbox', async () => {
    const buttons = await render();
    expect(root.querySelector('input[type="checkbox"]')).toBeNull();
    buttons.find((button) => button.textContent?.includes('Create New Wallet'))!.click();
    buttons.find((button) => button.textContent?.includes('Import Existing Wallet'))!.click();
    expect(mockCreateWallet).toHaveBeenCalledTimes(1);
    expect(mockImportWallet).toHaveBeenCalledTimes(1);
    expect(root.querySelector(`a[href="${APP_TERMS_OF_USE_URL}"]`)).not.toBeNull();
    expect(root.querySelector(`a[href="${APP_PRIVACY_POLICY_URL}"]`)).not.toBeNull();
  });

  it('prevents both actions during loading', async () => {
    const buttons = await render(true);
    const create = buttons.find((button) => button.textContent?.includes('Create New Wallet'))!;
    const importWallet = buttons.find((button) => button.textContent?.includes('Import Existing Wallet'))!;
    expect(create.disabled).toBe(true);
    expect(importWallet.disabled).toBe(true);
    create.click();
    importWallet.click();
    expect(mockCreateWallet).not.toHaveBeenCalled();
    expect(mockImportWallet).not.toHaveBeenCalled();
  });

  it('opens the saved wallets of the desktop app only when the user asks', async () => {
    const api = setupDesktopShell();
    await render();

    await waitForCondition(() => Boolean(findButton(root, OPEN_SAVED_WALLETS)));
    expect(api.writeWalletStorage).not.toHaveBeenCalledWith(expect.objectContaining({ clear: ['sdk', 'enclave'] }));
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    findButton(root, OPEN_SAVED_WALLETS)!.click();

    await waitForCondition(() => api.writeWalletStorage.mock.calls.some(([changes]) => changes.clear));
    expect(api.writeWalletStorage).toHaveBeenCalledWith(expect.objectContaining({
      clear: ['sdk', 'enclave'], set: expect.objectContaining({ sdk: SAVED_WALLET.snapshot.sdk }),
    }));
  });

  it('says why the saved wallets did not open', async () => {
    const api = setupDesktopShell();
    api.writeWalletStorage.mockImplementation((changes) => (changes.clear
      ? Promise.reject(new Error('Error invoking remote method: Error: database or disk is full'))
      : Promise.resolve()));
    await render();

    await waitForCondition(() => Boolean(findButton(root, OPEN_SAVED_WALLETS)));
    findButton(root, OPEN_SAVED_WALLETS)!.click();

    await waitForCondition(() => Boolean(root.querySelector('[role="alert"]')));
    expect(root.querySelector('[role="alert"]')!.textContent).toBe('Not enough space for wallet data.');
  });

  it('offers nothing while the file of the desktop app holds a wallet', async () => {
    const api = setupDesktopShell();
    api.readWalletStorage.mockResolvedValue({ accounts: SAVED_WALLET.snapshot.sdk.accounts });
    await render();

    await waitForCondition(() => api.readWalletStorage.mock.calls.length > 0);
    await pause(50);
    expect(findButton(root, OPEN_SAVED_WALLETS)).toBeUndefined();
  });

  it('does not look for saved wallets during loading', async () => {
    const api = setupDesktopShell();
    await render(true);

    expect(api.readOtherProfileStorage).not.toHaveBeenCalled();
    expect(findButton(root, OPEN_SAVED_WALLETS)).toBeUndefined();
  });

  it('does not look for saved wallets outside a shell that keeps the wallet in its file', async () => {
    const api = setupDesktopShell();
    jest.spyOn(walletStorage, 'getIsWalletStorageActive').mockReturnValue(false);
    await render();
    await pause(50);

    expect(api.readOtherProfileStorage).not.toHaveBeenCalled();
    expect(findButton(root, OPEN_SAVED_WALLETS)).toBeUndefined();
  });

  it.each([
    ['iOS', true, false, 'https://get.mywallet.io/ios-store?utm_source=mobile_web', undefined],
    ['Android', false, true, undefined, 'https://get.mywallet.io/android-store?utm_source=mobile_web'],
    ['a computer', false, false, undefined, undefined],
  ])('offers the store of the phone in a browser on %s', async (_, isIos, isAndroid, appStoreUrl, googlePlayUrl) => {
    jest.replaceProperty(environment, 'IS_WEB', true);
    jest.replaceProperty(environment, 'IS_IOS', isIos);
    jest.replaceProperty(environment, 'IS_ANDROID', isAndroid);
    setEnabledFeatures(['mobileStoreLinks']);
    await render();
    expect(root.querySelector('a[aria-label="App Store"]')?.getAttribute('href')).toBe(appStoreUrl);
    expect(root.querySelector('a[aria-label="Google Play"]')?.getAttribute('href')).toBe(googlePlayUrl);
    expect(root.querySelector('a[aria-label="Scan QR"]')).toBeNull();
  });

  it.each([undefined, [], ['another']])('offers no store until the backend turns it on: %j', async (features) => {
    jest.replaceProperty(environment, 'IS_WEB', true);
    jest.replaceProperty(environment, 'IS_IOS', true);
    setEnabledFeatures(features);
    await render();
    expect(root.querySelector('a[aria-label="App Store"]')).toBeNull();
  });

  it('offers no store outside a browser', async () => {
    jest.replaceProperty(environment, 'IS_WEB', false);
    jest.replaceProperty(environment, 'IS_IOS', true);
    setEnabledFeatures(['mobileStoreLinks']);
    await render();
    expect(root.querySelector('a[aria-label="App Store"]')).toBeNull();
  });

  it('keeps wallet creation hidden on legacy hosts', async () => {
    jest.replaceProperty(environment, 'IS_NEW_WALLET_CREATION_HIDDEN', true);
    const buttons = await render();
    expect(buttons.some((button) => button.textContent?.includes('Create New Wallet'))).toBe(false);
    expect(buttons.find((button) => button.textContent?.includes('Import Existing Wallet'))!.disabled).toBe(false);
    expect(root.querySelector(`a[href="${APP_TERMS_OF_USE_URL}"]`)).not.toBeNull();
  });
});
