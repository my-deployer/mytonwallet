import React, { memo } from '../../../../lib/teact/teact';

import type { ApiNft } from '../../../../api/types';

import { useCardArtworkUrl } from '../../../../hooks/useCardArtwork';
import useFlag from '../../../../hooks/useFlag';

import styles from './CustomCardPreview.module.scss';

import cardDefaultImg from '../../../../assets/cards/card.jpg';
import cardSkeletonBlack from '../../../../assets/cards/card_skeleton_black.svg';
import cardSkeletonDark from '../../../../assets/cards/card_skeleton_dark.svg';
import cardSkeletonGold from '../../../../assets/cards/card_skeleton_gold.svg';
import cardSkeletonLight from '../../../../assets/cards/card_skeleton_light.svg';
import cardSkeletonSilver from '../../../../assets/cards/card_skeleton_silver.svg';

interface OwnProps {
  nft?: ApiNft;
  className?: string;
}

function CustomCardPreview({ nft, className }: OwnProps) {
  const nftImageUrl = useCardArtworkUrl(nft);
  const imageUrl = nft ? nftImageUrl : cardDefaultImg;
  const skeletonUrl = getSkeletonUrl(nft);

  const [isImageLoaded, markImageLoaded] = useFlag(false);

  function handleImageLoad() {
    markImageLoaded();
  }

  return (
    <div className={className}>
      <div className={styles.container}>
        {imageUrl && (
          <img
            data-account-crossfade-image
            src={imageUrl}
            alt=""
            className={styles.image}
            onLoad={handleImageLoad}
          />
        )}
        {skeletonUrl && imageUrl && isImageLoaded && (
          <img
            data-account-crossfade-image
            src={skeletonUrl}
            alt=""
            className={styles.skeleton}
          />
        )}
      </div>
    </div>
  );
}

export default memo(CustomCardPreview);

function getSkeletonUrl(nft?: ApiNft): string | undefined {
  if (!nft) return cardSkeletonLight;
  const { mtwCardType, mtwCardTextType } = nft.metadata;

  if (!mtwCardType) return undefined;

  switch (mtwCardType) {
    case 'gold':
      return cardSkeletonGold;
    case 'silver':
      return cardSkeletonSilver;
    case 'black':
    case 'platinum':
      return cardSkeletonBlack;
    case 'standard':
      return mtwCardTextType === 'dark' ? cardSkeletonDark : cardSkeletonLight;
    default:
      return undefined;
  }
}
