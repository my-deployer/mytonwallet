import React from '../../../../lib/teact/teact';
import TeactDOM from '../../../../lib/teact/teact-dom';
import { setGlobal } from '../../../../global';

import type { Account, AccountChain } from '../../../../global/types';

import { INITIAL_STATE } from '../../../../global/initialState';
import { cloneDeep } from '../../../../util/iteratees';
import { pause } from '../../../../util/schedulers';

import Warnings from './Warnings';

const ACCOUNT_ID = '0-mainnet';
// Longer than the closing transition of a warning
const RENDER_DELAY_MS = 500;

const MULTISIG_TITLE = 'Multisig Wallet Detected';
const OTHER_KEY_TITLE = 'Another Key Can Spend Your Funds';

describe('Warnings', () => {
  let root: HTMLDivElement;

  function setWallet(tron: Partial<AccountChain>, type: Account['type'] = 'mnemonic') {
    const global = cloneDeep(INITIAL_STATE);
    global.currentAccountId = ACCOUNT_ID;
    global.accounts = {
      byId: { [ACCOUNT_ID]: { type, byChain: { ton: { address: 'U1' }, tron: { address: 'T1', ...tron } } } },
    };
    global.byAccountId = { [ACCOUNT_ID]: {} };
    setGlobal(global);
  }

  async function showWallet(...args: Parameters<typeof setWallet>) {
    setWallet(...args);
    await pause(RENDER_DELAY_MS);
  }

  beforeEach(async () => {
    root = document.createElement('div');
    document.body.appendChild(root);
    setWallet({});
    TeactDOM.render(<Warnings onOpenBackupWallet={jest.fn()} onHeightChange={jest.fn()} />, root);
    await pause(RENDER_DELAY_MS);
  });

  afterEach(() => {
    TeactDOM.render(undefined, root);
    root.remove();
  });

  it('warns that another key can spend, naming the chain, until the key is gone', async () => {
    expect(root.textContent).not.toContain(OTHER_KEY_TITLE);

    await showWallet({ canOthersSpend: true });
    expect(root.textContent).toContain(OTHER_KEY_TITLE);
    expect(root.textContent).toContain('can send your TRON funds without your approval');

    await showWallet({});
    expect(root.textContent).not.toContain(OTHER_KEY_TITLE);
  });

  it('shows only the multisig warning when both apply', async () => {
    await showWallet({ canOthersSpend: true, isMultisig: true });

    expect(root.textContent).toContain(MULTISIG_TITLE);
    expect(root.textContent).not.toContain(OTHER_KEY_TITLE);
  });

  it('does not warn about a view-only wallet', async () => {
    await showWallet({ canOthersSpend: true }, 'view');

    expect(root.textContent).not.toContain(OTHER_KEY_TITLE);
  });
});
