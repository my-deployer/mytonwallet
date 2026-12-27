import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { setGlobal } from '../../global';

import { DappProtocolType } from '../../api/dappProtocols/types';
import { DappConnectState } from '../../global/types';

import { INITIAL_STATE } from '../../global/initialState';
import { cloneDeep } from '../../util/iteratees';
import { pause } from '../../util/schedulers';

import DappConnectModal from './DappConnectModal';

it.each([
  ['mainnet', false],
  ['testnet', true],
] as const)('checks the required Base mainnet chain for a %s wallet', async (network, isDisabled) => {
  const accountId = `2-${network}`;
  const global = cloneDeep(INITIAL_STATE);
  global.currentAccountId = accountId;
  global.settings.isTestnet = network === 'testnet';
  global.accounts = { byId: { [accountId]: { type: 'hardware', byChain: { base: { address: '0x1' } } } } };
  global.dappConnectRequest = {
    state: DappConnectState.Info,
    accountId,
    dapp: {
      protocolType: DappProtocolType.WalletConnect,
      name: 'Example',
      url: 'https://example.org',
      connectedAt: 1,
      chains: [
        { chain: 'base', network: 'mainnet', address: '0x1', isRequired: true, requiresMatchingNetwork: true },
        { chain: 'base', network: 'testnet', address: '', requiresMatchingNetwork: true },
      ],
    },
  };
  setGlobal(global);

  const root = document.createElement('div');
  const portals = document.createElement('div');
  portals.id = 'portals';
  document.body.append(root, portals);
  try {
    TeactDOM.render(<DappConnectModal />, root);
    await pause(50);
    const connect = Array.from(portals.querySelectorAll('button'))
      .find((button) => button.textContent === 'Connect Wallet');
    expect(connect?.disabled).toBe(isDisabled);
  } finally {
    TeactDOM.render(undefined, root);
    root.remove();
    portals.remove();
  }
});
