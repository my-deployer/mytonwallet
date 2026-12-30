import React, {
  memo, useLayoutEffect, useRef,
} from '../../lib/teact/teact';

import type { ApiBaseCurrency, ApiNft } from '../../api/types';
import type { Account } from '../../global/types';
import type { FullBalance } from '../../util/calculateFullBalance';

import { IS_GRAMWALLET } from '../../config';
import buildClassName from '../../util/buildClassName';
import { getShortCurrencySymbol, splitCurrencySymbol } from '../../util/formatNumber';
import { IS_IOS, IS_SAFARI } from '../../util/windowEnvironment';

import useCardArtwork from '../../hooks/useCardArtwork';
import useCardController from '../../hooks/useCardController';
import useCardCustomization from '../../hooks/useCardCustomization';
import { useDeviceScreen } from '../../hooks/useDeviceScreen';
import useWindowSize from '../../hooks/useWindowSize';
import useFontScalePreview from './hooks/useFontScalePreview';

import CardAddress from '../main/sections/Card/CardAddress';
import CardSurface from '../main/sections/Card/CardSurface';
import AnimatedCounter from '../ui/AnimatedCounter';
import CardTilt from '../ui/CardTilt';
import CardArtwork from './CardArtwork';

import styles from './WalletCardPreview.module.scss';

interface OwnProps {
  account?: Account;
  balance?: FullBalance;
  baseCurrency?: ApiBaseCurrency;
  previewCardNft?: ApiNft;
  isDark?: boolean;
  isAnimationDisabled?: boolean;
  isTiltDisabled?: boolean;
  variant: 'left' | 'right' | 'middle';
}

function WalletCardPreview({
  account,
  balance,
  baseCurrency = 'USD',
  previewCardNft,
  isDark,
  isAnimationDisabled,
  isTiltDisabled,
  variant,
}: OwnProps) {
  const amountRef = useRef<HTMLDivElement>();
  const { cardRef, controller, handleMotionFrame } = useCardController();
  const shortBaseSymbol = getShortCurrencySymbol(baseCurrency);
  const { nft: shownCardNft, imageUrl: cardImageUrl } = useCardArtwork(previewCardNft, IS_GRAMWALLET);
  const { classNames: customCardClassName, withTextGradient } = useCardCustomization(shownCardNft);

  const { isPortrait } = useDeviceScreen();
  const { width: screenWidth } = useWindowSize();
  const { updateFontScale } = useFontScalePreview(amountRef, '--font-size-scale-preview');
  const screenWidthDep = isPortrait ? screenWidth : 0;

  const accountTitle = account?.title || 'My Wallet';

  const { primaryValue, primaryWholePart, primaryFractionPart } = balance || {};
  const { prefix, wholePart, suffix } = splitCurrencySymbol(primaryWholePart ?? '', shortBaseSymbol);

  useLayoutEffect(() => {
    if (primaryValue !== undefined) {
      updateFontScale();
    }
  }, [primaryFractionPart, primaryValue, primaryWholePart, shortBaseSymbol, updateFontScale, screenWidthDep]);

  function renderBalance() {
    const noAnimationCounter = IS_SAFARI || IS_IOS;

    return (
      <>
        <div className={styles.walletName}>{accountTitle}</div>
        <div ref={amountRef} className={buildClassName(styles.primaryValue, 'rounded-font')}>
          <span className={buildClassName(styles.currencySwitcher, withTextGradient && 'gradientText')}>
            {prefix && <span className={styles.currencySymbol}>{prefix}</span>}
            <AnimatedCounter isDisabled={noAnimationCounter} text={wholePart} />
            {primaryFractionPart && (
              <span className={styles.primaryFractionPart}>
                <AnimatedCounter isDisabled={noAnimationCounter} text={`.${primaryFractionPart}`} />
              </span>
            )}
            {suffix && (
              <span className={styles.primaryFractionPart}>&nbsp;{suffix}</span>
            )}
          </span>
        </div>
        <CardAddress isMinimized withTextGradient={withTextGradient} />
      </>
    );
  }

  const isMiddle = variant === 'middle';
  const card = (
    <div ref={cardRef} className={buildClassName(styles.container, customCardClassName, styles[variant])}>
      {isMiddle ? (
        <CardSurface
          nft={shownCardNft}
          imageUrl={cardImageUrl}
          isGramWallet={IS_GRAMWALLET}
          isDark={Boolean(isDark)}
          isDisabled={Boolean(isTiltDisabled)}
          noSwitchAnimation={isAnimationDisabled}
          noDepth
          controller={controller}
        />
      ) : (
        <CardArtwork />
      )}

      <div className={buildClassName(styles.containerInner, customCardClassName)}>
        {balance ? renderBalance() : (
          <div className={styles.walletName}>{accountTitle}</div>
        )}
      </div>
    </div>
  );

  if (!isMiddle) return card;

  return (
    <CardTilt isDisabled={isTiltDisabled} className={styles.tilt} onMotionFrame={handleMotionFrame}>
      {card}
    </CardTilt>
  );
}

export default memo(WalletCardPreview);
