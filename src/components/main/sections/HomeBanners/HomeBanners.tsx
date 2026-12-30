import type { ElementRef } from '../../../../lib/teact/teact';
import React, {
  memo, useEffect, useMemo, useRef, useState,
} from '../../../../lib/teact/teact';
import { getActions, getGlobal, withGlobal } from '../../../../global';

import type { ApiBaseCurrency, ApiInfoBannerPromotion } from '../../../../api/types';

import { ANIMATION_LEVEL_MIN, TONCOIN } from '../../../../config';
import {
  selectCurrentAccountHomeBanners, selectCurrentAccountId, selectIsCardAccountPending, selectIsFeatureEnabled,
  selectIsYearRecapBannerClosed, selectIsYearRecapNeeded, selectYearRecap,
} from '../../../../global/selectors';
import buildClassName from '../../../../util/buildClassName';
import { getYearRecapBannerId } from '../../../../util/yearRecap';

import useFlag from '../../../../hooks/useFlag';
import useHeightChange from '../../../../hooks/useHeightChange';
import useLastCallback from '../../../../hooks/useLastCallback';
import useSyncEffect from '../../../../hooks/useSyncEffect';

import InfoBanner from '../../../common/InfoBanner';
import YearRecapCapsule from './YearRecapCapsule';

import styles from './HomeBanners.module.scss';

interface OwnProps {
  /** The banner of the year recap, which its stories grow out of */
  yearRecapBannerRef: ElementRef<HTMLDivElement>;
  /** The same for the capsule that takes the place of the closed banner */
  yearRecapCapsuleRef: ElementRef<HTMLDivElement>;
  isYearRecapOpening: boolean;
  /** That takes long enough to show it */
  isYearRecapLongOpening: boolean;
  /** What opens the stories is on the page. Returns what to do once it is not. */
  onYearRecapShow: () => NoneToVoidFunction;
  onYearRecapOpen: NoneToVoidFunction;
  onHeightChange: (prevHeight: number, nextHeight: number) => void;
}

interface StateProps {
  accountId?: string;
  banners?: ApiInfoBannerPromotion[];
  yearRecapYear?: number;
  isYearRecapNeeded: boolean;
  isYearRecapBannerClosed: boolean;
  isYearRecapCapsuleEnabled: boolean;
  baseCurrency: ApiBaseCurrency;
  isSensitiveDataHidden?: true;
  noAnimation: boolean;
}

// Matches the closing transition in `HomeBanners.module.scss`
const CLOSE_DURATION = 300;

function HomeBanners({
  yearRecapBannerRef,
  yearRecapCapsuleRef,
  isYearRecapOpening,
  isYearRecapLongOpening,
  accountId,
  banners,
  yearRecapYear,
  isYearRecapNeeded,
  isYearRecapBannerClosed,
  isYearRecapCapsuleEnabled,
  baseCurrency,
  isSensitiveDataHidden,
  noAnimation,
  onYearRecapShow,
  onYearRecapOpen,
  onHeightChange,
}: OwnProps & StateProps) {
  const {
    startStaking, dismissHomeBanner, loadYearRecap, openMintCardModal, openBrowser,
  } = getActions();

  const ref = useRef<HTMLDivElement>();
  const [closingId, setClosingId] = useState<string>();
  const [grownId, setGrownId] = useState<string>();
  const [isYearRecapLeaving, markYearRecapLeaving, unmarkYearRecapLeaving] = useFlag();

  // Banner ids repeat across accounts, and with the landscape Agent open this component stays mounted when
  // the account changes. Without the reset, a banner closed on one account would stay hidden on the next one.
  useSyncEffect(() => {
    setClosingId(undefined);
    setGrownId(undefined);
    unmarkYearRecapLeaving();
  }, [accountId]);

  useEffect(() => {
    if (accountId && isYearRecapNeeded) loadYearRecap({ accountId });
  }, [accountId, isYearRecapNeeded, baseCurrency]);

  // The season's invitation stands before the banners of the server. Once the user closes it, a capsule stays above them
  // if the backend turns it on.
  const yearRecapBanner = useMemo(() => (
    yearRecapYear ? buildYearRecapBanner(yearRecapYear) : undefined
  ), [yearRecapYear]);
  const serverBanner = banners?.[0];
  const hasCapsule = Boolean(yearRecapBanner) && isYearRecapBannerClosed && isYearRecapCapsuleEnabled;
  const invitation = isYearRecapBannerClosed ? undefined : yearRecapBanner;
  const frontBanner = invitation ?? serverBanner;
  const nextBanner = invitation ? serverBanner : banners?.[1];
  const isClosing = frontBanner !== undefined && frontBanner.id === closingId;

  // The grown edge stays under the card that has just replaced the closed one, so only its content fades in
  const isGrownFront = frontBanner !== undefined && frontBanner.id === grownId && !isClosing;
  const shouldRenderEdge = Boolean(nextBanner) || isGrownFront;
  const isEdgeGrown = isClosing || (isGrownFront && !nextBanner);

  useHeightChange(ref, onHeightChange);

  const isYearRecapShown = Boolean(invitation) || hasCapsule;
  useEffect(() => (
    isYearRecapShown ? onYearRecapShow() : undefined
  ), [accountId, isYearRecapShown, onYearRecapShow]);

  const handleYearRecapClick = useLastCallback(() => {
    const global = getGlobal();
    if (accountId !== selectCurrentAccountId(global) || selectIsCardAccountPending(global)
      || isYearRecapOpening || (invitation && isClosing)) {
      return;
    }

    onYearRecapOpen();
  });

  const handleActionClick = useLastCallback((id: string) => {
    const global = getGlobal();
    if (!accountId || accountId !== selectCurrentAccountId(global) || selectIsCardAccountPending(global)
      || isClosing || serverBanner?.id !== id || selectCurrentAccountHomeBanners(global)?.[0] !== serverBanner) {
      return;
    }

    const { actionButton } = serverBanner.infoBanner;
    switch (actionButton.onClickAction) {
      case 'openEarn':
        startStaking({ tokenId: TONCOIN.tokenId });
        break;
      case 'openMintCardModal':
        openMintCardModal();
        break;
      case 'openInAppBrowser':
        // openUrl appends wallet addresses to subproject URLs. A banner opens only the approved URL.
        openBrowser({ url: actionButton.url });
        break;
    }
  });

  const handleClose = useLastCallback((id: string) => {
    setClosingId(id);
    setGrownId(nextBanner?.id);

    setTimeout(() => {
      dismissHomeBanner({ accountId: accountId!, id });
    }, noAnimation ? 0 : CLOSE_DURATION);
  });

  // The capsule, if there is one, comes in at once, and the card fades out over it
  const handleYearRecapClose = useLastCallback((id: string) => {
    if (isYearRecapOpening) return;

    if (!isYearRecapCapsuleEnabled) {
      handleClose(id);
      return;
    }

    if (!noAnimation) {
      markYearRecapLeaving();
      setTimeout(unmarkYearRecapLeaving, CLOSE_DURATION);
    }

    dismissHomeBanner({ accountId: accountId!, id });
  });

  return (
    <div
      ref={ref}
      className={buildClassName(
        styles.root, (hasCapsule || frontBanner) && styles.rootFilled, hasCapsule && styles.rootWithCapsule,
      )}
    >
      {shouldRenderEdge && (
        <div key="edge" className={buildClassName(styles.edge, isEdgeGrown && styles.edgeGrown)} />
      )}
      {yearRecapBanner && (!isYearRecapBannerClosed || isYearRecapLeaving) && (
        <InfoBanner
          ref={yearRecapBannerRef}
          key={yearRecapBanner.id}
          banner={yearRecapBanner}
          isBusy={isYearRecapOpening}
          isLoading={isYearRecapLongOpening}
          className={buildClassName(
            styles.banner, (hasCapsule || isClosing) && styles.bannerClosing, hasCapsule && styles.bannerLeft,
          )}
          onActionClick={handleYearRecapClick}
          onClose={handleYearRecapClose}
        />
      )}
      {hasCapsule && (
        <YearRecapCapsule
          ref={yearRecapCapsuleRef}
          key="capsule"
          year={yearRecapYear!}
          isBusy={isYearRecapOpening}
          isLoading={isYearRecapLongOpening}
          className={buildClassName(styles.capsule, frontBanner && styles.capsuleAboveBanner)}
          onClick={handleYearRecapClick}
        />
      )}
      {!invitation && serverBanner && (
        <InfoBanner
          key={serverBanner.id}
          banner={serverBanner}
          isPlainText={serverBanner.infoBanner.actionButton.onClickAction !== 'openEarn'}
          isSensitiveDataHidden={isSensitiveDataHidden}
          className={buildClassName(styles.banner, isClosing && styles.bannerClosing)}
          onActionClick={handleActionClick}
          onClose={handleClose}
        />
      )}
    </div>
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => {
  const accountId = selectCurrentAccountId(global);

  return {
    accountId,
    banners: selectCurrentAccountHomeBanners(global),
    yearRecapYear: accountId ? selectYearRecap(global, accountId)?.recap.year : undefined,
    isYearRecapNeeded: Boolean(accountId) && selectIsYearRecapNeeded(global, accountId),
    isYearRecapBannerClosed: Boolean(accountId) && selectIsYearRecapBannerClosed(global, accountId),
    isYearRecapCapsuleEnabled: selectIsFeatureEnabled(global, 'yearRecapCapsule'),
    baseCurrency: global.settings.baseCurrency,
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
    noAnimation: global.settings.animationLevel === ANIMATION_LEVEL_MIN,
  };
})(HomeBanners));

function buildYearRecapBanner(year: number) {
  return {
    id: getYearRecapBannerId(year),
    infoBanner: {
      title: '$year_recap_banner_title',
      description: '$year_recap_banner_text',
      textValues: { '%year%': String(year) },
      actionButton: { title: '$year_recap_banner_button' },
    },
  };
}
