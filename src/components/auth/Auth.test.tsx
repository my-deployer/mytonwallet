// Imports schedule layout work, so they must share the test clock
import '../../../tests/initFakeTimers';
import '../../global/actions/api/auth';

import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { getActions, setGlobal } from '../../global';

import type { GlobalState } from '../../global/types';
import { AppState } from '../../global/types';

import { INITIAL_STATE } from '../../global/initialState';
import Deferred from '../../util/Deferred';

import Auth from './Auth';

const MOCK_MNEMONIC = 'plastic burst injury easily panther auto snack call volume humor ritual thrive'.split(' ');
const ENCLAVE_TOKEN = 'enclave-token';
const NEW_ACCOUNTS: NonNullable<GlobalState['auth']['accounts']> = [
  { accountId: '0-mainnet', byChain: { ton: { address: 'EQ-new' } } },
];

let mockImportMnemonic: Deferred<typeof NEW_ACCOUNTS>;

jest.mock('../../api', () => ({
  callApi: jest.fn((method: string) => Promise.resolve(method === 'generateMnemonic' ? MOCK_MNEMONIC : undefined)),
  callApiWithThrow: jest.fn((method: string) => (
    method === 'importMnemonic' ? mockImportMnemonic.promise : Promise.resolve(undefined)
  )),
}));
jest.mock('../../enclave', () => ({
  ...jest.requireActual('../../enclave'),
  enclave: { importSecret: jest.fn(() => Promise.resolve()) },
}));
jest.mock('../ui/AnimatedIconWithPreview', () => ({ __esModule: true, default: () => undefined }));
jest.mock('./WelcomeParticles', () => () => undefined);

describe('Auth', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    mockImportMnemonic = new Deferred();
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.runAllTimersAsync();
    root.remove();
  });

  it('opens the secret words with a saved passcode only once the wallet is created', async () => {
    setGlobal({
      ...INITIAL_STATE,
      appState: AppState.Auth,
      authTypes: ['passcode'],
      enclaveSession: { token: ENCLAVE_TOKEN },
    });
    TeactDOM.render(<Auth />, root);
    getActions().startCreatingWallet({ enclaveToken: ENCLAVE_TOKEN });
    await jest.advanceTimersByTimeAsync(1000);

    // Each rule unlocks the next one
    for (let i = 0; i < 3; i++) {
      getShownScreen().querySelectorAll('input')[i].click();
      await jest.advanceTimersByTimeAsync(100);
    }
    expect(Array.from(getShownScreen().querySelectorAll('input')).every((input) => input.checked)).toBe(true);

    expect(getGoToWordsButton().disabled).toBe(true);
    getGoToWordsButton().click();
    await jest.advanceTimersByTimeAsync(1000);
    expect(getShownScreen().textContent).not.toContain(MOCK_MNEMONIC[0]);

    mockImportMnemonic.resolve(NEW_ACCOUNTS);
    await jest.advanceTimersByTimeAsync(100);
    expect(getGoToWordsButton().disabled).toBe(false);

    getGoToWordsButton().click();
    await jest.advanceTimersByTimeAsync(1000);
    expect(getShownScreen().textContent).toContain(MOCK_MNEMONIC[0]);
  });

  // The screen a transition is heading to, or the one it has settled on
  function getShownScreen() {
    return root.querySelector(':scope > .Transition > :is(.Transition_slide-to, .Transition_slide-active)')!;
  }

  function getGoToWordsButton() {
    return Array.from(getShownScreen().querySelectorAll('button'))
      .find((button) => button.textContent === 'Go to Words')!;
  }
});
