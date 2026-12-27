import type { LangFn } from '../../../util/langProvider';
import type { ConfirmationAsset } from '../../common/helpers/confirmationHeader';

import buildDappTransferSuccessToast from './buildDappTransferSuccessToast';

const lang = Object.assign(((key: string) => key) as unknown as LangFn, { isRtl: true });

describe('buildDappTransferSuccessToast', () => {
  it('keeps an amount whole beside the name of the dApp in a right-to-left language', () => {
    const asset = { type: 'token', token: { symbol: 'TON', decimals: 9 }, amount: 5_000_000_000n } as ConfirmationAsset;

    expect(buildDappTransferSuccessToast(lang, { assets: [asset], dappName: 'Fragment' }).detail)
      .toBe('\u20665 TON\u2069 · Fragment');
  });

  it('leaves the direction of an NFT name to its own words', () => {
    const asset = { type: 'nft', name: 'بطاقة' } as unknown as ConfirmationAsset;

    expect(buildDappTransferSuccessToast(lang, { assets: [asset], dappName: 'Fragment' }).detail)
      .toBe('بطاقة · Fragment');
  });
});
