import { getActions, getGlobal } from '../../global';

import type { ApiPerpsMarketAsset, ApiStakingState, ApiSwapAsset, ApiTokenWithPrice } from '../../api/types';
import type { Account, GlobalState } from '../../global/types';
import { TransferState } from '../../global/types';

import * as config from '../../config';
import {
  ARBITRUM,
  BASE,
  ETH,
  MYCOIN_MAINNET,
  SOLANA,
  SOLANA_USDC_MAINNET,
  TON_USDE,
  TON_USDT_MAINNET,
  TON_USDT_TESTNET,
  TONCOIN,
  TRC20_USDT_MAINNET,
  TRC20_USDT_TESTNET,
  TRX,
} from '../../config';
import { INITIAL_STATE } from '../../global/initialState';
import { buildPerpsMarketFixture } from '../../../tests/helpers/perpsMarket';
import { callApi } from '../../api';
import { processDeeplink, processSelfDeeplink } from './index';
import { matchTokenActionPath } from './tokenAction';

jest.mock('../../global', () => ({
  addActionHandler: jest.fn(),
  getActions: jest.fn(),
  getGlobal: jest.fn(),
  setGlobal: jest.fn(),
}));

jest.mock('../../api', () => ({
  callApi: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../renderPromise', () => ({
  waitRender: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../api/db/dexie', () => ({
  loadLegacyTokenAliases: jest.fn().mockResolvedValue({}),
}));

jest.mock('../../global/actions/api/perpsTrade', () => ({}));

const ACCOUNT_ID = '0-mainnet';
const TON_ADDRESS = 'EQAIsixsrb93f9kDyplo_bK5OdgW5r0WCcIJZdGOUG1B282S';
const EVM_ADDRESS = '0x9429C8Af1089efD542b313156Af2DFA35c7e0a81';

const FAKE_USDT = buildToken({
  tokenId: 'ton:EQAvlWFDxGF2lXm67y4yzC17wYKD9A0guwPkMs1gOsM__NOT', symbol: 'USDT', chain: 'ton', isPopular: true,
});
const TON_DOGS = buildToken({
  tokenId: 'ton:EQCvxJy4eG8hyHBFsZ7eePxrRsUQSFE_jpptRAYBmcG_DOGS', symbol: 'DOGS', chain: 'ton',
});
const BASE_DOGS = buildToken({
  tokenId: 'base:0x0000000000000000000000000000000000000001', symbol: 'DOGS', chain: 'base',
});

let actions: Record<string, jest.Mock>;
let global: GlobalState;

beforeEach(() => {
  (callApi as jest.Mock).mockReset().mockResolvedValue(undefined);
  actions = Object.fromEntries([
    'startTransfer', 'cancelTransfer', 'openReceiveModal', 'startTokenTrade', 'startTokenSwap', 'startSwap',
    'startStaking', 'startPerpsTrade', 'loadPerpsMarket', 'showTokenActivity', 'showError', 'switchToWallet',
  ].map((name) => [name, jest.fn()]));
  global = {
    ...INITIAL_STATE,
    isFuturesEnabled: true,
    currentAccountId: ACCOUNT_ID,
    accounts: { byId: { [ACCOUNT_ID]: buildAccount(['ton', 'tron', 'solana', 'ethereum', 'base', 'arbitrum']) } },
    byAccountId: { [ACCOUNT_ID]: { balances: { byTokenId: {} }, isAppReady: true } },
    settings: { ...INITIAL_STATE.settings, isTestnet: false, byAccountId: { [ACCOUNT_ID]: {} } },
  } as GlobalState;
  setTokens([
    TONCOIN, TRX, SOLANA, ETH, BASE, ARBITRUM, TON_USDT_MAINNET, TON_USDT_TESTNET, TRC20_USDT_MAINNET,
    TRC20_USDT_TESTNET, SOLANA_USDC_MAINNET, MYCOIN_MAINNET, TON_USDE,
  ].map(buildToken));
  setBalances({ [TONCOIN.tokenId]: 5_000_000_000n });

  jest.mocked(getActions).mockReturnValue(actions as unknown as ReturnType<typeof getActions>);
  jest.mocked(getGlobal).mockImplementation(() => global);
});

describe('token action links', () => {
  it.each(['send', 'receive', 'fund', 'buy', 'sell', 'swap', 'stake', 'long', 'short'])(
    'recognizes both %s routes before Explorer starts the wallet',
    (action) => {
      expect(matchTokenActionPath(`/${action}/ton%3Ausdt`)?.action).toBe(action);
      expect(matchTokenActionPath(`/token/gram/${action}`)?.action).toBe(action);
    },
  );

  it.each([
    '/token/gram', '/token/ton:native', `/token/ton/${TON_ADDRESS}`, '/tx/ton/hash', '/tx/ton/buy',
    '/buy', '/swap', '/token/usdt/transfer', '/transfer/usdt', '/buy/usdt/extra',
  ])('leaves %s to the usual Explorer handling', (path) => {
    expect(matchTokenActionPath(path)).toBeUndefined();
  });

  it.each([
    ['send', 'startTransfer', { tokenId: 'ton:native', shouldRequireFreshAuth: true }],
    ['receive', 'openReceiveModal', { chain: 'ton' }],
    ['fund', 'openReceiveModal', { chain: 'ton' }],
    ['buy', 'startTokenTrade', { tokenId: 'ton:native', direction: 'buy' }],
    ['sell', 'startTokenTrade', { tokenId: 'ton:native', direction: 'sell' }],
    ['swap', 'startTokenSwap', { tokenId: 'ton:native' }],
    ['stake', 'startStaking', { tokenId: 'ton:native' }],
  ])('opens %s for the token in both orders', async (action, handler, payload) => {
    const links = [
      `https://my.tt/${action}/gram`, `mtw://${action}/TON`, `https://my.tt/token/gram/${action}`,
      `mtw://token/ton:native/${action}`,
    ];

    for (const link of links) {
      actions[handler].mockClear();

      expect(await processSelfDeeplink(link)).toBe(true);
      expect(actions[handler]).toHaveBeenCalledTimes(1);
      expect(actions[handler]).toHaveBeenCalledWith(payload);
    }

    expect(actions.showError).not.toHaveBeenCalled();
  });

  it('opens Receive from a bare fund link', async () => {
    expect(await processSelfDeeplink('https://my.tt/fund')).toBe(true);
    expect(actions.openReceiveModal).toHaveBeenCalledWith();
  });

  it('keeps the recipient of a send link and the address of a token link', async () => {
    expect(await processSelfDeeplink(`mtw://send/ton:${TON_ADDRESS}`)).toBe(true);
    expect(actions.startTransfer).toHaveBeenCalledWith(expect.objectContaining({ toAddress: TON_ADDRESS }));

    expect(await processSelfDeeplink('mtw://token/ton:native')).toBe(true);
    expect(actions.showTokenActivity).toHaveBeenCalledWith({ tokenId: 'ton:native' });
  });

  it('keeps the values of a send link that names no recipient', async () => {
    setBalances({ [TONCOIN.tokenId]: 1n, [TON_USDT_MAINNET.tokenId]: 1_000_000n });

    await processSelfDeeplink(`mtw://send/ton:?token=${TON_USDT_MAINNET.tokenId}&amount=5&text=Coffee`);
    expect(actions.startTransfer).toHaveBeenCalledWith({
      tokenId: TON_USDT_MAINNET.tokenId, amount: 5n, comment: 'Coffee', shouldRequireFreshAuth: true,
    });
  });

  it('leaves transfer links to the TON standard', async () => {
    setBalances({ [TONCOIN.tokenId]: 1n, [TON_USDT_MAINNET.tokenId]: 1_000_000n });

    const params = `amount=5&text=hi&jetton=${TON_USDT_MAINNET.tokenAddress}`;
    await processSelfDeeplink(`https://my.tt/transfer/${TON_ADDRESS}?${params}`);
    expect(actions.startTransfer).toHaveBeenLastCalledWith({
      toAddress: TON_ADDRESS,
      tokenId: TON_USDT_MAINNET.tokenId,
      amount: 5n,
      comment: 'hi',
      shouldRequireFreshAuth: true,
    });

    await processSelfDeeplink('https://my.tt/transfer/usdt');
    expect(actions.startTransfer).toHaveBeenLastCalledWith({ tokenId: 'ton:native', shouldRequireFreshAuth: true });
    expect(await processSelfDeeplink('https://my.tt/token/usdt/transfer')).toBe(false);
    expect(actions.startTransfer).toHaveBeenCalledTimes(2);
  });

  it('refuses the action in a view-only wallet in both orders', async () => {
    global.accounts!.byId[ACCOUNT_ID].type = 'view';

    for (const link of ['mtw://send/gram', 'mtw://token/gram/send', 'mtw://token/gram/buy', 'mtw://long/btc']) {
      actions.showError.mockClear();

      expect(await processSelfDeeplink(link)).toBe(false);
      expect(actions.showError).toHaveBeenCalledWith({ error: '$action_not_available_view_mode' });
    }

    expect(actions.startTransfer).not.toHaveBeenCalled();
    expect(actions.startTokenTrade).not.toHaveBeenCalled();
  });

  it('refuses the action in explorer mode, where the token itself opens', async () => {
    const explorer = jest.replaceProperty(config, 'IS_EXPLORER', true);

    try {
      expect(await processSelfDeeplink('mtw://token/gram/send')).toBe(false);
      expect(actions.startTransfer).not.toHaveBeenCalled();
    } finally {
      explorer.restore();
    }
  });
});

describe('the token of a ticker', () => {
  it('is the USDT the wallet holds the most of', async () => {
    setBalances({ [TON_USDT_MAINNET.tokenId]: 1_000_000n, [TRC20_USDT_MAINNET.tokenId]: 7_000_000n });
    await processSelfDeeplink('mtw://send/usdt');
    expect(actions.startTransfer).toHaveBeenLastCalledWith(expect.objectContaining({
      tokenId: 'tron:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    }));

    setBalances({ [TON_USDT_MAINNET.tokenId]: 8_000_000n, [TRC20_USDT_MAINNET.tokenId]: 7_000_000n });
    await processSelfDeeplink('mtw://send/usdt');
    expect(actions.startTransfer).toHaveBeenLastCalledWith(expect.objectContaining({
      tokenId: 'ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs',
    }));
  });

  it('is the USDT the wallet holds the most of before the prices load', async () => {
    global.tokenInfo.byTokenId[TRC20_USDT_MAINNET.tokenId].priceUsd = 0;
    setBalances({ [TON_USDT_MAINNET.tokenId]: 1_000_000n, [TRC20_USDT_MAINNET.tokenId]: 7_000_000n });

    await processSelfDeeplink('mtw://send/usdt');
    expect(actions.startTransfer).toHaveBeenCalledWith(expect.objectContaining({
      tokenId: TRC20_USDT_MAINNET.tokenId,
    }));
  });

  it('is never a look-alike of an official token, even one the wallet holds', async () => {
    setTokens([FAKE_USDT, buildToken(TON_USDT_MAINNET), buildToken(TRC20_USDT_MAINNET)]);
    setBalances({ [FAKE_USDT.tokenId]: 900_000_000_000n });

    await processSelfDeeplink('mtw://buy/usdt');
    expect(actions.startTokenTrade).toHaveBeenCalledWith({
      tokenId: 'ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', direction: 'buy',
    });

    await processSelfDeeplink('mtw://send/usdt');
    expect(actions.startTransfer).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$dont_have_required_token' });
  });

  it('prefers a chain of the wallet, then the chain order', async () => {
    await processSelfDeeplink('mtw://receive/eth');
    expect(actions.openReceiveModal).toHaveBeenLastCalledWith({ chain: 'ethereum' });

    global.accounts!.byId[ACCOUNT_ID] = buildAccount(['ton', 'base']);
    await processSelfDeeplink('mtw://receive/eth');
    expect(actions.openReceiveModal).toHaveBeenLastCalledWith({ chain: 'base' });
  });

  it('is the testnet USDT on testnet', async () => {
    global.settings.isTestnet = true;
    global.accounts!.byId[ACCOUNT_ID] = buildAccount(['tron']);
    setBalances({ [TRC20_USDT_TESTNET.tokenId]: 1_000_000n });

    await processSelfDeeplink('mtw://send/usdt');
    expect(actions.startTransfer).toHaveBeenCalledWith(expect.objectContaining({
      tokenId: 'tron:TG3XXyExBkPp9nzdajDZsozEu4BkaSJozs',
    }));
  });

  it('is a listed token only when no other listed token shares the ticker', async () => {
    setTokens([TON_DOGS]);
    await processSelfDeeplink('mtw://buy/dogs');
    expect(actions.startTokenTrade).toHaveBeenCalledWith({ tokenId: TON_DOGS.tokenId, direction: 'buy' });

    actions.startTokenTrade.mockClear();
    setTokens([TON_DOGS, BASE_DOGS]);
    setBalances({ [BASE_DOGS.tokenId]: 1_000_000_000n });
    expect(await processSelfDeeplink('mtw://buy/dogs')).toBe(true);
    expect(actions.startTokenTrade).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$unknown_token_address' });

    await processSelfDeeplink(`mtw://token/${TON_DOGS.tokenId}/buy`);
    expect(actions.startTokenTrade).toHaveBeenCalledWith({ tokenId: TON_DOGS.tokenId, direction: 'buy' });
  });

  it('waits for the whole catalogue, which can hold another token with it', async () => {
    setTokens([BASE_DOGS]);
    mockCatalogLoad(() => setTokens([BASE_DOGS, { ...TON_DOGS, isPopular: true }]));

    await processSelfDeeplink('mtw://receive/dogs');
    expect(actions.openReceiveModal).toHaveBeenCalledWith({ chain: 'ton' });
  });

  it('is never a token that only the wallet knows', async () => {
    const airdrop = { ...TON_DOGS, isFromBackend: undefined };
    setTokens([buildToken(TONCOIN)]);
    global.tokenInfo.byTokenId[airdrop.tokenId] = airdrop;
    setBalances({ [airdrop.tokenId]: 1_000_000_000n });

    await processSelfDeeplink('mtw://send/dogs');
    expect(actions.startTransfer).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$unknown_token_address' });
  });
});

describe('a token named with its chain', () => {
  it.each([
    ['mtw://send/tron:usdt', 'startTransfer', { tokenId: TRC20_USDT_MAINNET.tokenId, shouldRequireFreshAuth: true }],
    ['mtw://send/ton:native', 'startTransfer', { tokenId: 'ton:native', shouldRequireFreshAuth: true }],
    ['mtw://token/tron:usdt/send', 'startTransfer', {
      tokenId: TRC20_USDT_MAINNET.tokenId, shouldRequireFreshAuth: true,
    }],
    ['mtw://buy/tron:usdt', 'startTokenTrade', { tokenId: TRC20_USDT_MAINNET.tokenId, direction: 'buy' }],
    ['mtw://swap/solana:usdc', 'startTokenSwap', { tokenId: SOLANA_USDC_MAINNET.tokenId }],
    ['mtw://fund/base:eth', 'openReceiveModal', { chain: 'base' }],
    ['https://my.tt/send/ton%3Ausdt', 'startTransfer', {
      tokenId: TON_USDT_MAINNET.tokenId, shouldRequireFreshAuth: true,
    }],
    ['https://my.tt/send/ton:USD₮', 'startTransfer', {
      tokenId: TON_USDT_MAINNET.tokenId, shouldRequireFreshAuth: true,
    }],
    ['https://my.tt/send/TON:usdt', 'startTransfer', {
      tokenId: TON_USDT_MAINNET.tokenId, shouldRequireFreshAuth: true,
    }],
  ])('opens %s on that chain, whatever the wallet holds elsewhere', async (link, handler, payload) => {
    setBalances({
      [TONCOIN.tokenId]: 1n, [TON_USDT_MAINNET.tokenId]: 900_000_000n, [TRC20_USDT_MAINNET.tokenId]: 1_000_000n,
    });

    expect(await processSelfDeeplink(link)).toBe(true);
    expect(actions[handler]).toHaveBeenCalledWith(payload);
    expect(actions.showError).not.toHaveBeenCalled();
  });

  it('is the token, not a recipient, when a bare send link names its contract', async () => {
    setBalances({ [TONCOIN.tokenId]: 1n, [TON_USDT_MAINNET.tokenId]: 1_000_000n });

    await processSelfDeeplink(`mtw://send/${TON_USDT_MAINNET.tokenId}`);
    expect(actions.startTransfer).toHaveBeenLastCalledWith({
      tokenId: TON_USDT_MAINNET.tokenId, shouldRequireFreshAuth: true,
    });

    await processSelfDeeplink(`mtw://send/${TON_USDT_MAINNET.tokenId}?amount=5`);
    expect(actions.startTransfer).toHaveBeenLastCalledWith({
      toAddress: TON_USDT_MAINNET.tokenAddress, tokenId: 'ton:native', amount: 5n, shouldRequireFreshAuth: true,
    });
  });

  it('is not a recipient on a cold start, when its contract is not in the catalogue yet', async () => {
    global.accounts!.byId[ACCOUNT_ID] = buildAccount(['ton']);
    setTokens([buildToken(TONCOIN)]);
    setBalances({ [TON_DOGS.tokenId]: 1n });
    mockCatalogLoad(() => setTokens([buildToken(TONCOIN), TON_DOGS]));

    await processSelfDeeplink(`mtw://send/${TON_DOGS.tokenId}`);
    expect(actions.startTransfer).toHaveBeenCalledWith({ tokenId: TON_DOGS.tokenId, shouldRequireFreshAuth: true });
  });

  it('is refused, not replaced by the native coin, when the wallet does not know it', async () => {
    await processSelfDeeplink('mtw://send/polygon:usdc');
    expect(actions.startTransfer).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$unknown_token_address' });
  });

  it('is looked up again once the token catalogue loads', async () => {
    const polygonUsdc = buildToken({
      tokenId: 'polygon:0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', symbol: 'USDC', chain: 'polygon',
    });
    global.accounts!.byId[ACCOUNT_ID] = buildAccount(['ton', 'polygon']);
    mockCatalogLoad(() => setTokens([polygonUsdc]));

    await processSelfDeeplink('mtw://receive/polygon:usdc');
    expect(actions.openReceiveModal).toHaveBeenCalledWith({ chain: 'polygon' });
  });

  it('is not a look-alike on that chain', async () => {
    setTokens([FAKE_USDT, buildToken(TON_USDT_MAINNET)]);

    await processSelfDeeplink('mtw://buy/ton:usdt');
    expect(actions.startTokenTrade).toHaveBeenCalledWith({ tokenId: TON_USDT_MAINNET.tokenId, direction: 'buy' });
  });

  it('is an official stablecoin the chain config lists beside its main ones', async () => {
    const polygonUsdc = buildToken({
      tokenId: 'polygon:0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', symbol: 'USDC', chain: 'polygon',
    });
    const lookAlike = buildToken({
      tokenId: 'polygon:0x0000000000000000000000000000000000000001', symbol: 'USDC', chain: 'polygon', isPopular: true,
    });
    setTokens([lookAlike, polygonUsdc]);

    await processSelfDeeplink('mtw://buy/polygon:usdc');
    expect(actions.startTokenTrade).toHaveBeenCalledWith({ tokenId: polygonUsdc.tokenId, direction: 'buy' });
  });

  it('is unknown when that chain has no such token', async () => {
    await processSelfDeeplink('mtw://buy/ton:sol');
    expect(actions.startTokenTrade).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$unknown_token_address' });
  });
});

describe('links to the screen of a token', () => {
  it.each([
    ['https://my.tt/token/gram', 'ton:native'],
    ['https://my.tt/token/toncoin', 'ton:native'],
    ['https://my.tt/token/ton:native', 'ton:native'],
    ['https://my.tt/token/ton:gram', 'ton:native'],
    ['https://my.tt/token/ton:EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', TON_USDT_MAINNET.tokenId],
    ['https://my.tt/token/ton:usdt', TON_USDT_MAINNET.tokenId],
    ['https://my.tt/token/ton%3AUSDT', TON_USDT_MAINNET.tokenId],
    ['https://my.tt/token/TON:USDT', TON_USDT_MAINNET.tokenId],
    ['https://my.tt/token/tron:usdt', TRC20_USDT_MAINNET.tokenId],
    ['https://my.tt/token/solana:usdc', SOLANA_USDC_MAINNET.tokenId],
    // A legacy token ID
    ['https://my.tt/token/arb', 'arbitrum:native'],
  ])('opens %s', async (link, tokenId) => {
    expect(await processSelfDeeplink(link)).toBe(true);
    expect(actions.showTokenActivity).toHaveBeenCalledWith({ tokenId });
    expect(actions.showError).not.toHaveBeenCalled();
  });

  it.each(['mtw://token/base:dogs', `mtw://token/${BASE_DOGS.tokenId}`])(
    'waits for the catalogue to open %s on a cold start', async (link) => {
      mockCatalogLoad(() => setTokens([BASE_DOGS]));

      expect(await processSelfDeeplink(link)).toBe(true);
      expect(actions.showTokenActivity).toHaveBeenCalledWith({ tokenId: BASE_DOGS.tokenId });
    },
  );

  it('takes the network of the ticker from the link', async () => {
    global.settings.isTestnet = true;
    global.accounts!.byId = { '0-testnet': buildAccount(['ton']) };
    global.currentAccountId = '0-testnet';

    await processSelfDeeplink('https://my.tt/token/ton:usdt?testnet=true');
    expect(actions.showTokenActivity).toHaveBeenCalledWith({ tokenId: TON_USDT_TESTNET.tokenId });
  });

  it('reports a ticker that names no token', async () => {
    expect(await processSelfDeeplink('https://my.tt/token/ton:nothing')).toBe(false);
    expect(actions.showTokenActivity).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$unknown_token_address' });
  });
});

describe('refusals of token action links', () => {
  it('refuses to fund a token whose chain the wallet lacks', async () => {
    global.accounts!.byId[ACCOUNT_ID] = buildAccount(['ton']);

    expect(await processSelfDeeplink('mtw://fund/trx')).toBe(true);
    expect(actions.openReceiveModal).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$unsupported_chain' });
  });

  it('refuses to send a coin whose chain the wallet lacks, though every account lists it', async () => {
    global.accounts!.byId[ACCOUNT_ID] = { ...buildAccount(['ton']), type: 'hardware' };
    setBalances({ [TONCOIN.tokenId]: 1n, [SOLANA.tokenId]: 0n });

    await processSelfDeeplink('mtw://send/sol');
    expect(actions.startTransfer).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$dont_have_required_token' });
  });

  it('keeps a form that the user opened while the catalogue was loading', async () => {
    const jup = buildToken({
      tokenId: 'solana:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP', chain: 'solana',
    });
    setBalances({ [jup.tokenId]: 1n });
    mockCatalogLoad(() => {
      setTokens([jup]);
      global.currentTransfer = { ...global.currentTransfer, state: TransferState.Initial, startId: 2 };
    });

    expect(await processSelfDeeplink('mtw://send/jup')).toBe(true);
    expect(actions.cancelTransfer).not.toHaveBeenCalled();
    expect(actions.startTransfer).not.toHaveBeenCalled();
  });

  it.each(['mtw://send/jup', 'mtw://receive/jup', 'mtw://buy/gram', 'mtw://stake/usde'])(
    'opens nothing from %s over a wallet that the user started to view meanwhile', async (link) => {
      global.swapTokenInfo = { ...global.swapTokenInfo, isLoaded: undefined };
      jest.mocked(callApi).mockReturnValueOnce(new Promise(() => undefined) as any);

      await withFakeTimers(async () => {
        const promise = processSelfDeeplink(link);
        await jest.advanceTimersByTimeAsync(1000);
        global.accounts!.byId['view'] = { ...buildAccount(['ton', 'solana']), type: 'view', isTemporary: true };
        global.currentTemporaryViewAccountId = 'view';
        await jest.advanceTimersByTimeAsync(10_000);
        expect(await promise).toBe(true);
      });

      for (const handler of ['startTransfer', 'openReceiveModal', 'startTokenTrade', 'startStaking', 'showError']) {
        expect(actions[handler]).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ['the user switches the wallet', () => {
      global.currentAccountId = '1-mainnet';
    }],
    ['the user opens another Send', () => {
      global.currentTransfer = { ...global.currentTransfer, state: TransferState.Initial, startId: 2 };
    }],
    ['a site asks for a transfer', () => {
      global.currentTransfer = { ...global.currentTransfer, state: TransferState.Initial };
    }],
  ])('opens nothing from a link to a recipient when %s meanwhile', async (_, change) => {
    global.accounts!.byId['1-mainnet'] = buildAccount(['ton']);
    mockCatalogLoad(change);

    expect(await processSelfDeeplink(`mtw://send/ton:${TON_ADDRESS}`)).toBe(true);
    expect(actions.cancelTransfer).not.toHaveBeenCalled();
    expect(actions.startTransfer).not.toHaveBeenCalled();
  });

  it.each(['mtw://receive/ton', `ton://transfer/${TON_ADDRESS}`])(
    'opens nothing from a waiting link once %s comes', async (newerLink) => {
      let loadCatalog!: NoneToVoidFunction;
      jest.mocked(callApi).mockReturnValueOnce(new Promise<undefined>((resolve) => {
        loadCatalog = () => resolve(undefined);
      }) as any);

      const olderResult = processSelfDeeplink('mtw://receive/jup');
      await new Promise(process.nextTick);
      expect(await processDeeplink(newerLink)).toBe(true);

      setTokens([buildToken({
        tokenId: 'solana:JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP', chain: 'solana',
      })]);
      loadCatalog();
      expect(await olderResult).toBe(true);
      expect(actions.openReceiveModal).not.toHaveBeenCalledWith({ chain: 'solana' });
      expect(actions.showError).not.toHaveBeenCalled();
    },
  );

  it('reports an unknown token when the catalogue does not load in ten seconds', async () => {
    jest.mocked(callApi).mockReturnValueOnce(new Promise(() => undefined) as any);

    await withFakeTimers(async () => {
      const promise = processSelfDeeplink('mtw://send/jup');
      await jest.advanceTimersByTimeAsync(10_000);
      expect(await promise).toBe(true);
    });

    expect(actions.showError).toHaveBeenCalledWith({ error: '$unknown_token_address' });
  });

  it('opens nothing when the network changes while the catalogue loads', async () => {
    global.swapTokenInfo = { ...global.swapTokenInfo, isLoaded: undefined };

    await withFakeTimers(async () => {
      const promise = processSelfDeeplink('mtw://buy/gram');
      await jest.advanceTimersByTimeAsync(1000);
      // A network without wallets keeps the current account
      global.settings.isTestnet = true;
      global.swapTokenInfo = { ...global.swapTokenInfo, isLoaded: true };
      await jest.advanceTimersByTimeAsync(100);
      expect(await promise).toBe(true);
    });

    expect(actions.startTokenTrade).not.toHaveBeenCalled();
  });

  it('opens Send while the balances are still loading', async () => {
    global.byAccountId[ACCOUNT_ID] = {};

    await processSelfDeeplink('mtw://send/trx');
    expect(actions.startTransfer).toHaveBeenCalledWith(expect.objectContaining({ tokenId: 'tron:native' }));
  });

  it.each([
    ['mtw://send/usdt', 'startTransfer', { tokenId: TRC20_USDT_MAINNET.tokenId, shouldRequireFreshAuth: true }],
    ['mtw://send/tron:usdt', 'startTransfer', { tokenId: TRC20_USDT_MAINNET.tokenId, shouldRequireFreshAuth: true }],
    ['mtw://sell/usdt', 'startTokenTrade', { tokenId: TRC20_USDT_MAINNET.tokenId, direction: 'sell' }],
  ])('waits only for the balances of a new wallet to open %s', async (link, handler, payload) => {
    jest.mocked(callApi).mockReturnValue(new Promise(() => undefined) as any);
    global.byAccountId[ACCOUNT_ID] = { balances: { byTokenId: { [TONCOIN.tokenId]: 0n } } };

    await withFakeTimers(async () => {
      const promise = processSelfDeeplink(link);
      await jest.advanceTimersByTimeAsync(1000);
      expect(actions[handler]).not.toHaveBeenCalled();
      expect(actions.showError).not.toHaveBeenCalled();

      global.byAccountId = { [ACCOUNT_ID]: { isAppReady: true } };
      setBalances({ [TONCOIN.tokenId]: 0n, [TRC20_USDT_MAINNET.tokenId]: 7_000_000n });
      await jest.advanceTimersByTimeAsync(100);
      expect(await promise).toBe(true);
    });

    expect(actions[handler]).toHaveBeenCalledWith(payload);
  });

  it.each([
    ['mtw://receive/gram', 'openReceiveModal'],
    ['mtw://receive/tron:usdt', 'openReceiveModal'],
    ['mtw://receive/dogs', 'openReceiveModal'],
    ['mtw://token/dogs', 'showTokenActivity'],
    ['mtw://buy/dogs', 'startTokenTrade'],
    [`mtw://send/ton:${TON_ADDRESS}`, 'startTransfer'],
    ['mtw://receive/nothing', 'showError'],
  ])('does not wait for the balances to handle %s', async (link, handler) => {
    setTokens([...Object.values(global.tokenInfo.byTokenId), TON_DOGS]);
    global.byAccountId[ACCOUNT_ID] = {};

    await withFakeTimers(async () => {
      void processSelfDeeplink(link);
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(actions[handler]).toHaveBeenCalledTimes(1);
  });

  it('waits for the balance of a native coin that the wallet does not list yet', async () => {
    global.byAccountId[ACCOUNT_ID] = { balances: { byTokenId: { [TONCOIN.tokenId]: 0n } } };

    await withFakeTimers(async () => {
      const promise = processSelfDeeplink('mtw://send/sol');
      await jest.advanceTimersByTimeAsync(1000);
      expect(actions.showError).not.toHaveBeenCalled();

      setBalances({ [TONCOIN.tokenId]: 0n, [SOLANA.tokenId]: 5n });
      await jest.advanceTimersByTimeAsync(100);
      expect(await promise).toBe(true);
    });

    expect(actions.startTransfer).toHaveBeenCalledWith(expect.objectContaining({ tokenId: SOLANA.tokenId }));
  });

  it('refuses a token that is not held in ten seconds in all when nothing loads', async () => {
    setTokens([buildToken(TONCOIN)]);
    global.byAccountId[ACCOUNT_ID] = { balances: { byTokenId: { [TONCOIN.tokenId]: 0n } } };
    (callApi as jest.Mock).mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => {
        setTokens([buildToken(TONCOIN), TON_DOGS]);
        resolve(undefined);
      }, 6000);
    }));

    await withFakeTimers(async () => {
      void processSelfDeeplink('mtw://send/dogs');
      await jest.advanceTimersByTimeAsync(9000);
      expect(actions.showError).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1100);
    });

    expect(actions.showError).toHaveBeenCalledWith({ error: '$dont_have_required_token' });
  });

  it.each(['buy', 'sell', 'swap'])('refuses %s on testnet and on Ledger', async (action) => {
    global.settings.isTestnet = true;
    await processSelfDeeplink(`mtw://${action}/gram`);
    expect(actions.showError).toHaveBeenLastCalledWith({ error: 'Swap is not supported in Testnet.' });

    global.settings.isTestnet = false;
    global.accounts!.byId[ACCOUNT_ID].type = 'hardware';
    await processSelfDeeplink(`mtw://${action}/gram`);
    expect(actions.showError).toHaveBeenLastCalledWith({ error: 'Swap is not yet supported by Ledger.' });

    expect(actions.startTokenTrade).not.toHaveBeenCalled();
    expect(actions.startTokenSwap).not.toHaveBeenCalled();
  });

  it('waits for the swap catalogue before it picks the token', async () => {
    setBalances({ [TRC20_USDT_MAINNET.tokenId]: 7_000_000n });
    const { byTokenId } = global.swapTokenInfo;
    global.swapTokenInfo = { byTokenId: { [TON_USDT_MAINNET.tokenId]: byTokenId[TON_USDT_MAINNET.tokenId] } };

    await withFakeTimers(async () => {
      const promise = processSelfDeeplink('mtw://sell/usdt');
      await jest.advanceTimersByTimeAsync(1000);
      expect(actions.startTokenTrade).not.toHaveBeenCalled();

      global.swapTokenInfo = { byTokenId, isLoaded: true };
      await jest.advanceTimersByTimeAsync(100);
      expect(await promise).toBe(true);
    });

    expect(actions.startTokenTrade).toHaveBeenCalledWith({
      tokenId: 'tron:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', direction: 'sell',
    });
  });

  it('reports the swap unavailable when the catalogue never loads', async () => {
    global.swapTokenInfo = { ...global.swapTokenInfo, isLoaded: undefined };

    await withFakeTimers(async () => {
      const promise = processSelfDeeplink('mtw://buy/gram');
      await jest.advanceTimersByTimeAsync(10_000);
      expect(await promise).toBe(true);
    });

    expect(actions.showError).toHaveBeenCalledWith({ error: '$swap_service_unavailable' });
    expect(actions.startTokenTrade).not.toHaveBeenCalled();
  });

  it('opens nothing when the wallet changes while the catalogue loads', async () => {
    global.swapTokenInfo = { ...global.swapTokenInfo, isLoaded: undefined };

    await withFakeTimers(async () => {
      const promise = processSelfDeeplink('mtw://buy/gram');
      await jest.advanceTimersByTimeAsync(1000);
      global.currentAccountId = '1-mainnet';
      global.swapTokenInfo = { ...global.swapTokenInfo, isLoaded: true };
      await jest.advanceTimersByTimeAsync(100);
      expect(await promise).toBe(true);
    });

    expect(actions.startTokenTrade).not.toHaveBeenCalled();
  });

  it('does not trade an LP token', async () => {
    global.tokenInfo.byTokenId[TON_USDE.tokenId].type = 'lp_token';

    await processSelfDeeplink('mtw://buy/usde');
    expect(actions.startTokenTrade).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$unknown_token_address' });
  });

  it('stakes only the tokens that take new stakes', async () => {
    setStakingTokens([TONCOIN.tokenId, TONCOIN.tokenId, MYCOIN_MAINNET.tokenId, TON_USDE.tokenId]);

    await processSelfDeeplink('mtw://stake/usde');
    expect(actions.startStaking).toHaveBeenLastCalledWith({ tokenId: TON_USDE.tokenId });
    await processSelfDeeplink('mtw://stake/gram');
    expect(actions.startStaking).toHaveBeenLastCalledWith({ tokenId: 'ton:native' });

    actions.startStaking.mockClear();

    for (const ticker of ['my', 'trx']) {
      actions.showError.mockClear();
      await processSelfDeeplink(`mtw://stake/${ticker}`);
      expect(actions.showError).toHaveBeenCalledWith({ error: '$unsupported_deeplink_parameter' });
    }

    expect(actions.startStaking).not.toHaveBeenCalled();
  });

  it('waits for the staking states of a new wallet', async () => {
    await withFakeTimers(async () => {
      const promise = processSelfDeeplink('mtw://stake/usde');
      await jest.advanceTimersByTimeAsync(1000);
      expect(actions.showError).not.toHaveBeenCalled();

      setStakingTokens([TONCOIN.tokenId, TON_USDE.tokenId]);
      await jest.advanceTimersByTimeAsync(100);
      expect(await promise).toBe(true);
    });

    expect(actions.startStaking).toHaveBeenCalledWith({ tokenId: TON_USDE.tokenId });
  });
});

describe('long and short links', () => {
  beforeEach(() => {
    setMarkets([
      buildMarket({ id: 'hyperliquid:xyz:BTC', symbol: 'BTC', dex: 'xyz' }),
      buildMarket({ id: 'hyperliquid:hl:BTC', symbol: 'BTC', dex: '' }),
      buildMarket({ id: 'hyperliquid:hl:TON', symbol: 'TON', dex: '' }),
      buildMarket({ id: 'hyperliquid:hl:OLD', symbol: 'OLD', dex: '', isDelisted: true }),
    ]);
  });

  it.each([
    ['mtw://long/btc', 'long', 'hyperliquid:hl:BTC'],
    ['https://my.tt/token/btc/short', 'short', 'hyperliquid:hl:BTC'],
    ['mtw://short/gram', 'short', 'hyperliquid:hl:TON'],
    ['mtw://token/ton:native/long', 'long', 'hyperliquid:hl:TON'],
  ])('opens the order form from %s', async (link, side, assetId) => {
    expect(await processSelfDeeplink(link)).toBe(true);
    expect(actions.startPerpsTrade).toHaveBeenCalledWith({
      kind: 'open', side, assetId, prefill: { accountId: ACCOUNT_ID },
    });
    expect(actions.showError).not.toHaveBeenCalled();
  });

  it('loads the markets first when Futures has not been opened yet', async () => {
    const { market } = global.perps;
    global.perps = { ...global.perps, market: undefined };
    actions.loadPerpsMarket.mockImplementation(() => {
      global.perps = { ...global.perps, market };
    });

    expect(await processSelfDeeplink('mtw://long/btc')).toBe(true);
    expect(actions.startPerpsTrade).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'hyperliquid:hl:BTC' }));
  });

  it('waits for the token catalogue when the link names a chain', async () => {
    setMarkets([buildMarket({ id: 'hyperliquid:hl:DOGS', symbol: 'DOGS', dex: '' })]);
    mockCatalogLoad(() => setTokens([BASE_DOGS]));

    expect(await processSelfDeeplink('mtw://long/base:dogs')).toBe(true);
    expect(actions.startPerpsTrade).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'hyperliquid:hl:DOGS' }));
  });

  it('waits until the backend tells whether the app has Futures', async () => {
    global.isFuturesEnabled = undefined;

    await withFakeTimers(async () => {
      const promise = processSelfDeeplink('mtw://long/btc');
      await jest.advanceTimersByTimeAsync(1000);
      expect(actions.showError).not.toHaveBeenCalled();

      global.isFuturesEnabled = true;
      await jest.advanceTimersByTimeAsync(100);
      expect(await promise).toBe(true);
    });

    expect(actions.startPerpsTrade).toHaveBeenCalledWith(expect.objectContaining({ assetId: 'hyperliquid:hl:BTC' }));
  });

  it('says that Futures are unavailable, not that the wallet lacks them, when the config does not load', async () => {
    global.isFuturesEnabled = undefined;

    await withFakeTimers(async () => {
      const promise = processSelfDeeplink('mtw://long/btc');
      await jest.advanceTimersByTimeAsync(9000);
      expect(actions.showError).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(1500);
      await promise;
    });

    expect(actions.startPerpsTrade).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledTimes(1);
    expect(actions.showError).toHaveBeenCalledWith({ error: 'Futures are unavailable. Please try again later.' });
  });

  it.each(['mnemonic', 'view'] as const)(
    'acts as a link to Futures on a %s wallet while the backend leaves Futures out', async (type) => {
      global.accounts!.byId[ACCOUNT_ID].type = type;
      global.isFuturesEnabled = false;

      for (const link of [
        'https://my.tt/futures', 'https://my.tt/long/btc', 'mtw://short/ton', 'mtw://token/btc/long',
      ]) {
        actions.switchToWallet.mockClear();

        expect(await processSelfDeeplink(link)).toBe(true);
        expect(actions.switchToWallet).toHaveBeenCalledTimes(1);
      }

      expect(actions.startPerpsTrade).not.toHaveBeenCalled();
      expect(actions.showError).not.toHaveBeenCalled();
    },
  );

  it.each(['mnemonic', 'view'] as const)(
    'shows no error on a %s wallet when the awaited config leaves Futures out', async (type) => {
      global.accounts!.byId[ACCOUNT_ID].type = type;
      global.isFuturesEnabled = undefined;

      await withFakeTimers(async () => {
        const promise = processSelfDeeplink('mtw://long/btc');
        await jest.advanceTimersByTimeAsync(1000);

        global.isFuturesEnabled = false;
        await jest.advanceTimersByTimeAsync(100);
        expect(await promise).toBe(true);
      });

      expect(actions.switchToWallet).toHaveBeenCalledTimes(1);
      expect(actions.startPerpsTrade).not.toHaveBeenCalled();
      expect(actions.showError).not.toHaveBeenCalled();
    },
  );

  it.each(['old', 'usdt', 'invalid:btc'])('refuses %s, which has no open market', async (ticker) => {
    await processSelfDeeplink(`mtw://long/${ticker}`);
    expect(actions.startPerpsTrade).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledWith({ error: '$unsupported_deeplink_parameter' });
  });

  it('explains why the wallet has no Futures', async () => {
    global.accounts!.byId[ACCOUNT_ID] = buildAccount(['ton']);

    await processSelfDeeplink('mtw://long/btc');
    expect(actions.startPerpsTrade).not.toHaveBeenCalled();
    expect(actions.showError).toHaveBeenCalledTimes(1);
  });
});

function buildAccount(chains: string[]) {
  const byChain = Object.fromEntries(chains.map((chain) => [chain, { address: EVM_ADDRESS }]));

  return { type: 'mnemonic', byChain } as Account;
}

function buildToken(token: Partial<ApiTokenWithPrice>) {
  return {
    name: token.symbol, decimals: 9, percentChange24h: 0, isFromBackend: true, ...token, priceUsd: 1,
  } as ApiTokenWithPrice;
}

function buildMarket(market: Partial<ApiPerpsMarketAsset>) {
  return market as ApiPerpsMarketAsset;
}

function setTokens(tokens: ApiTokenWithPrice[]) {
  const byTokenId = Object.fromEntries(tokens.map((token) => [token.tokenId, { ...token }]));
  global.tokenInfo = { byTokenId };
  global.swapTokenInfo = {
    byTokenId: { ...byTokenId } as unknown as Record<string, ApiSwapAsset>,
    isLoaded: true,
  };
}

function setBalances(byTokenId: Record<string, bigint>) {
  global.byAccountId = { [ACCOUNT_ID]: { ...global.byAccountId[ACCOUNT_ID], balances: { byTokenId } } };
}

function setStakingTokens(tokenIds: string[]) {
  const stateById = Object.fromEntries(tokenIds.map((tokenId, index) => (
    [`${index}`, { id: `${index}`, tokenId } as ApiStakingState]
  )));
  global.byAccountId = { [ACCOUNT_ID]: { ...global.byAccountId[ACCOUNT_ID], staking: { stateById } } };
}

function setMarkets(assets: ApiPerpsMarketAsset[]) {
  global.perps = { ...global.perps, market: buildPerpsMarketFixture(assets) };
}

function mockCatalogLoad(load: NoneToVoidFunction) {
  (callApi as jest.Mock).mockImplementation((method: string) => {
    if (method === 'waitDataPreload') load();
    return Promise.resolve(method === 'buildTokenId' ? BASE_DOGS.tokenId : undefined);
  });
}

async function withFakeTimers(run: () => Promise<void>) {
  jest.useFakeTimers();

  try {
    await run();
  } finally {
    jest.useRealTimers();
  }
}
