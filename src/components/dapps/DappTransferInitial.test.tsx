import React from '../../lib/teact/teact';
import TeactDOM from '../../lib/teact/teact-dom';
import { setGlobal } from '../../global';

import type { ApiDappTransfer, ApiTokenWithPrice } from '../../api/types';
import { DappProtocolType } from '../../api/dappProtocols/types';
import { TransferState } from '../../global/types';

import { INITIAL_STATE } from '../../global/initialState';
import { cloneDeep } from '../../util/iteratees';
import { pause } from '../../util/schedulers';

import DappTransferInitial from './DappTransferInitial';

const ACCOUNT_ID = '0-mainnet';
const OWN_ADDRESS = 'UQB1oaczmMfb4QhVpaCytrVIGLlyrOg6jYIcvQ6DW_ukUIZJ';
const TOKEN_WALLET_ADDRESS = 'EQB3yYN2m844RVYi84n-aI4OmyWgG68QjSj-CJ87Wy58qP7o';
const RECIPIENT_ADDRESS = 'UQAzNQFFJClTGi0KWNd1KMU1ro0vlNh6vGq3_BFuo3F6_h0l';
const USDT_MINTER_ADDRESS = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
const TOKEN_ID = 'ton-EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';

const ROW_WITH_RECIPIENT = '1 USD₮ + 0.05 GRAM to UQAzNQ···F6_h0l';
const ROW_WITH_CONTRACT = '1 USD₮ + 0.05 GRAM to EQB3yY···58qP7o · Recipient: UQAzNQ···F6_h0l';

it.each([
  ['names only the recipient that the SDK shows', RECIPIENT_ADDRESS, ROW_WITH_RECIPIENT],
  ['adds the recipient to the contract that the SDK shows', TOKEN_WALLET_ADDRESS, ROW_WITH_CONTRACT],
] as const)('the row of a token transfer %s', async (_title, displayedToAddress, rowText) => {
  setGlobal(buildGlobal(displayedToAddress));

  const root = document.createElement('div');
  document.body.append(root);
  try {
    TeactDOM.render(<DappTransferInitial />, root);
    await pause(50);

    const row = Array.from(root.querySelectorAll('div'))
      .find((element) => element.textContent?.startsWith('1 USD₮') && element.querySelector('bdi'));
    expect(row?.textContent).toBe(rowText);
  } finally {
    TeactDOM.render(undefined, root);
    root.remove();
  }
});

function buildGlobal(displayedToAddress: string) {
  const global = cloneDeep(INITIAL_STATE);
  global.currentAccountId = ACCOUNT_ID;
  global.accounts = { byId: { [ACCOUNT_ID]: { type: 'mnemonic', byChain: { ton: { address: OWN_ADDRESS } } } } };
  global.tokenInfo.byTokenId[TOKEN_ID] = {
    tokenId: TOKEN_ID,
    chain: 'ton',
    symbol: 'USD₮',
    name: 'Tether USD',
    decimals: 6,
    tokenAddress: USDT_MINTER_ADDRESS,
    priceUsd: 1,
    percentChange24h: 0,
    isFromBackend: true,
  } satisfies ApiTokenWithPrice;
  global.currentDappTransfer = {
    state: TransferState.Initial,
    dapp: {
      protocolType: DappProtocolType.TonConnect,
      name: 'Example',
      url: 'https://example.org',
      connectedAt: 1,
    },
    transactions: [buildTokenTransfer(displayedToAddress)],
  };

  return global;
}

function buildTokenTransfer(displayedToAddress: string): ApiDappTransfer {
  return {
    chain: 'ton',
    toAddress: TOKEN_WALLET_ADDRESS,
    normalizedAddress: TOKEN_WALLET_ADDRESS,
    displayedToAddress,
    amount: 50_000_000n,
    networkFee: 0n,
    isUnknown: false,
    isDangerous: false,
    payload: {
      type: 'tokens:transfer',
      queryId: 0n,
      amount: 1_000_000n,
      destination: RECIPIENT_ADDRESS,
      responseDestination: OWN_ADDRESS,
      forwardAmount: 1n,
      tokenId: TOKEN_ID,
      tokenAddress: USDT_MINTER_ADDRESS,
    },
  };
}
