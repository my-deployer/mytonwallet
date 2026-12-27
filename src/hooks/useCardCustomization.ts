import type { ApiMyWalletCardBorderShineType, ApiNft } from '../api/types';

import buildClassName from '../util/buildClassName';
import { getCardNftImageUrl } from '../util/url';

interface CardCustomizationResult {
  backgroundImageUrl?: string;
  withTextGradient: boolean;
  classNames: string;
  borderShineType?: ApiMyWalletCardBorderShineType;
}

export default function useCardCustomization(
  cardNft?: ApiNft,
): CardCustomizationResult {
  const { mtwCardType, mtwCardTextType, mtwCardBorderShineType } = cardNft?.metadata || {};
  const withTextGradient = !!mtwCardType && mtwCardType !== 'standard';
  const mywalletCardTextTypeClass = mtwCardType !== 'standard'
    ? undefined
    : (mtwCardTextType === 'dark' ? 'MyWalletCard__darkText' : 'MyWalletCard__lightText');

  const backgroundImageUrl = cardNft ? getCardNftImageUrl(cardNft) : undefined;

  return {
    backgroundImageUrl,
    withTextGradient,
    classNames: buildClassName(mtwCardType && `MyWalletCard__${mtwCardType}`, mywalletCardTextTypeClass),
    borderShineType: mtwCardBorderShineType,
  };
}
