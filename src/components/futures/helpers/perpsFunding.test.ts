import type { ApiPerpsDepositAsset } from '../../../api/types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import {
  findDepositAssetWorthMore, findFundingSourceForIncrease, findLargestFundingSource,
} from './perpsFunding';
import { buildPickerTokens } from './perpsFundingTokens';

const GRAM: ApiPerpsDepositAsset = {
  tokenId: 'ton:native', symbol: 'GRAM', name: 'Gram', decimals: 9, blockchain: 'ton', image: '', priceUsd: 0.75,
  sources: ['nearIntents'],
};
// Tokens no swap deposit takes, which pay through a route
const DUST: ApiPerpsDepositAsset = {
  tokenId: 'ton:EQDUST', symbol: 'DUST', name: 'Dust', decimals: 9, blockchain: 'ton', contract: 'EQDUST', image: '',
  priceUsd: 0.02, sources: ['route'],
};
const MINT: ApiPerpsDepositAsset = { ...DUST, tokenId: 'ton:EQMINT', symbol: 'MINT', name: 'Mint', contract: 'EQMINT' };
const ASSETS = [GRAM, DUST, MINT];
const CHAINS = { ton: {}, arbitrum: {} };
const UNIT = 1_000_000_000n;

describe('the tokens the payment picker offers', () => {
  const pick = (balances: Record<string, bigint>) => (
    buildPickerTokens(ASSETS, balances, CHAINS, {}, 'USD', { USD: '1' } as any).map(({ tokenId }) => tokenId)
  );

  it('lists a token that pays through a route only while the wallet holds it', () => {
    // A token a swap deposit takes is offered with no balance too, as before
    expect(pick({})).toEqual([ARBITRUM_USDC_MAINNET.tokenId, 'ton:native']);
    expect(pick({ 'ton:EQDUST': 5n * UNIT })).toEqual([ARBITRUM_USDC_MAINNET.tokenId, 'ton:native', 'ton:EQDUST']);
  });
});

describe('the token an open is paid with by default', () => {
  const find = (balances: Record<string, bigint>) => findDepositAssetWorthMore(ASSETS, balances, CHAINS);

  it('is a token that pays through a route only when nothing in the wallet pays directly', () => {
    // 10000 DUST are worth $200, and nothing else is held
    expect(find({ 'ton:EQDUST': 10_000n * UNIT, 'ton:EQMINT': 100n * UNIT })).toBe('ton:EQDUST');
    // 1 GRAM is worth $0.75, far less than the DUST, and pays without a swap before it
    expect(find({ 'ton:EQDUST': 10_000n * UNIT, 'ton:native': UNIT })).toBe('ton:native');
    // USDC on Arbitrum pays through CCTP, the default with no token named
    expect(find({ 'ton:EQDUST': 10_000n * UNIT, [ARBITRUM_USDC_MAINNET.tokenId]: 1_000_000n })).toBeUndefined();
    expect(find({})).toBeUndefined();
  });
});

describe('what an edit of a position is paid with by default', () => {
  const find = (spendableUsdc: string | undefined, balances: Record<string, bigint>, required?: number) => (
    findLargestFundingSource(spendableUsdc, ASSETS, balances, CHAINS, undefined, required)
  );

  it('is the source worth the most: the Futures Balance, the USDC on Arbitrum or another token', () => {
    const balances = { [ARBITRUM_USDC_MAINNET.tokenId]: 5_000_000n, 'ton:native': 10n * UNIT };
    // $5 of USDC on Arbitrum and $7.50 of GRAM
    expect(find('8', balances)).toEqual({ fundingSource: 'balance' });
    expect(find('6', balances)).toEqual({ depositTokenId: 'ton:native' });
    expect(find('6', { [ARBITRUM_USDC_MAINNET.tokenId]: 7_000_000n })).toEqual({ fundingSource: 'bridge' });
  });

  it('is the Futures Balance before a token that has to be swapped first, unless it is too small to use', () => {
    // 10000 DUST are worth $200
    expect(find('1', { 'ton:EQDUST': 10_000n * UNIT })).toEqual({ fundingSource: 'balance' });
    expect(find('0.2', { 'ton:EQDUST': 10_000n * UNIT })).toEqual({ depositTokenId: 'ton:EQDUST' });
    expect(find(undefined, {})).toEqual({ fundingSource: 'bridge' });
  });

  it('is a token that has to be swapped first once the rest holds less than the edit adds', () => {
    // 10000 DUST are worth $200
    const balances = { 'ton:EQDUST': 10_000n * UNIT, [ARBITRUM_USDC_MAINNET.tokenId]: 5_000_000n };
    expect(find('1', balances, 5)).toEqual({ fundingSource: 'bridge' });
    expect(find('1', balances, 50)).toEqual({ depositTokenId: 'ton:EQDUST' });
    expect(find('20', balances, 10)).toEqual({ fundingSource: 'balance' });
    // Nothing covers it, and $20 of the Futures Balance is more than $2 of DUST
    expect(find('20', { 'ton:EQDUST': 100n * UNIT }, 50)).toEqual({ fundingSource: 'balance' });
  });

  it('is the Futures Balance however small where the wallet has nothing, as a margin has no minimum to add', () => {
    expect(find('0.2', {})).toEqual({ fundingSource: 'balance' });
    expect(find('0.2', { [ARBITRUM_USDC_MAINNET.tokenId]: 300_000n })).toEqual({ fundingSource: 'bridge' });
    expect(find('0', {})).toEqual({ fundingSource: 'bridge' });
  });
});

describe('where an edit moves to by itself after its amount has changed', () => {
  /** What the Futures Balance and the wallet hold, in dollars */
  interface Funds { futures?: number; arbitrum?: number; gram?: number; dust?: number }
  const find = (
    current: { fundingSource?: 'balance' | 'bridge'; depositTokenId?: string },
    required: number,
    { futures = 0, arbitrum = 0, gram = 0, dust = 0 }: Funds,
    pickedUsdc = { balance: 0, bridge: 0 },
  ) => findFundingSourceForIncrease({
    current,
    required,
    pickedUsdc,
    spendableUsdc: String(futures),
    depositAssets: ASSETS,
    // GRAM costs $0.75 and DUST $0.02
    balancesByTokenId: {
      [ARBITRUM_USDC_MAINNET.tokenId]: BigInt(arbitrum * 1e6),
      'ton:native': BigInt(gram / 0.75) * UNIT,
      'ton:EQDUST': BigInt(dust / 0.02) * UNIT,
    },
    availableChains: CHAINS,
  });
  const GRAM_SOURCE = { depositTokenId: 'ton:native' };
  const DUST_SOURCE = { depositTokenId: 'ton:EQDUST' };

  it('is nowhere while its USDC covers the change, whatever else comes in', () => {
    expect(find({ fundingSource: 'balance' }, 50, { futures: 50, arbitrum: 500, gram: 900 })).toBeUndefined();
    expect(find({ fundingSource: 'bridge' }, 50, { futures: 500, arbitrum: 50, gram: 900 })).toBeUndefined();
  });

  it('is the USDC that has come in since the source was picked, once it covers the change and its fees', () => {
    // $50 with 5% and $1 for the fees are $53.50
    expect(find(GRAM_SOURCE, 50, { futures: 53, gram: 90 })).toBeUndefined();
    expect(find(GRAM_SOURCE, 50, { futures: 54, gram: 90 })).toEqual({ fundingSource: 'balance' });
    expect(find(GRAM_SOURCE, 50, { arbitrum: 54, gram: 90 })).toEqual({ fundingSource: 'bridge' });
    expect(find(DUST_SOURCE, 50, { arbitrum: 54, dust: 90 })).toEqual({ fundingSource: 'bridge' });
    expect(find(GRAM_SOURCE, 50, { futures: 60, arbitrum: 70, gram: 90 })).toEqual({ fundingSource: 'balance' });
    expect(find({ fundingSource: 'balance' }, 50, { futures: 3, arbitrum: 60 })).toEqual({ fundingSource: 'bridge' });
  });

  it('is nowhere for the USDC that was there when the source was picked', () => {
    expect(find(GRAM_SOURCE, 50, { arbitrum: 60, gram: 90 }, { balance: 0, bridge: 60 })).toBeUndefined();
    expect(find(GRAM_SOURCE, 50, { arbitrum: 60, gram: 90 }, { balance: 0, bridge: 80 })).toBeUndefined();
  });

  it('is the source worth the most once the present one holds less than the change and that one covers it', () => {
    expect(find({ fundingSource: 'bridge' }, 50, { arbitrum: 30, gram: 90 })).toEqual(GRAM_SOURCE);
    expect(find(GRAM_SOURCE, 50, { futures: 60, gram: 30 }, { balance: 60, bridge: 0 }))
      .toEqual({ fundingSource: 'balance' });
    // Nothing covers it
    expect(find({ fundingSource: 'bridge' }, 50, { arbitrum: 30, gram: 45 })).toBeUndefined();
  });

  it('is a token that has to be swapped first only while the others hold less than the change', () => {
    expect(find({ fundingSource: 'balance' }, 50, { futures: 3, dust: 90 })).toEqual(DUST_SOURCE);
    expect(find(DUST_SOURCE, 50, { futures: 3, dust: 90 })).toBeUndefined();
    expect(find(DUST_SOURCE, 2, { futures: 3, dust: 90 }, { balance: 3, bridge: 0 }))
      .toEqual({ fundingSource: 'balance' });
    expect(find(DUST_SOURCE, 50, { gram: 75, dust: 90 })).toEqual(GRAM_SOURCE);
  });
});
