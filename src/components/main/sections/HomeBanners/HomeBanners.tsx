import type { ElementRef } from '../../../../lib/teact/teact';
import React, {
  memo, useEffect, useMemo, useRef, useState,
} from '../../../../lib/teact/teact';
import { getActions, getGlobal, withGlobal } from '../../../../global';

import type { ApiBaseCurrency, ApiInfoBannerPromotion } from '../../../../api/types';

import { ANIMATION_LEVEL_MIN, TONCOIN } from '../../../../config';
import {
  selectCurrentAccountHomeBanners, selectCurrentAccountId, selectIsCardAccountPending, selectIsYearRecapNeeded,
  selectYearRecap,
} from '../../../../global/selectors';
import buildClassName from '../../../../util/buildClassName';
import { getYearRecapBannerId } from '../../../../util/yearRecap';
import { getCanOpenStoriesBySelf } from '../../../yearRecap/helpers/selfOpening';

import useHeightChange from '../../../../hooks/useHeightChange';
import useInterval from '../../../../hooks/useInterval';
import useLastCallback from '../../../../hooks/useLastCallback';
import useSyncEffect from '../../../../hooks/useSyncEffect';

import InfoBanner from '../../../common/InfoBanner';

import styles from './HomeBanners.module.scss';

interface OwnProps {
  /** Whether Home is the screen in front, not one that stays rendered under another screen or beside an open section */
  isActive?: boolean;
  /** The banner of the year recap, which its stories grow out of */
  yearRecapBannerRef: ElementRef<HTMLDivElement>;
  isYearRecapOpening: boolean;
  /** The year of the stories on the screen. Their wallet is noted as shown by then, and the banner stays under them. */
  shownYearRecapYear?: number;
  /** `isBySelf` is for the stories that open with no tap */
  onYearRecapOpen: (isBySelf?: boolean) => void;
  onHeightChange: (prevHeight: number, nextHeight: number) => void;
}

interface StateProps {
  accountId?: string;
  banners?: ApiInfoBannerPromotion[];
  yearRecapYear?: number;
  isYearRecapNeeded: boolean;
  baseCurrency: ApiBaseCurrency;
  isSensitiveDataHidden?: true;
  noAnimation: boolean;
}

// Matches the closing transition in `HomeBanners.module.scss`
const CLOSE_DURATION = 300;
/** In ms. How often a counted recap looks whether its stories can open by themselves by now. */
const YEAR_RECAP_SELF_OPENING_CHECK_PERIOD = 500;

function HomeBanners({
  isActive,
  yearRecapBannerRef,
  isYearRecapOpening,
  shownYearRecapYear,
  accountId,
  banners,
  yearRecapYear,
  isYearRecapNeeded,
  baseCurrency,
  isSensitiveDataHidden,
  noAnimation,
  onYearRecapOpen,
  onHeightChange,
}: OwnProps & StateProps) {
  const {
    startStaking, dismissHomeBanner, loadYearRecap, openMintCardModal, openBrowser,
  } = getActions();

  const ref = useRef<HTMLDivElement>();
  const [closingId, setClosingId] = useState<string>();
  const [grownId, setGrownId] = useState<string>();

  // Banner ids repeat across accounts, and with the landscape Agent open this component stays mounted when
  // the account changes. Without the reset, a banner closed on one account would stay hidden on the next one.
  useSyncEffect(() => {
    setClosingId(undefined);
    setGrownId(undefined);
  }, [accountId]);

  useEffect(() => {
    if (accountId && isYearRecapNeeded) loadYearRecap({ accountId });
  }, [accountId, isYearRecapNeeded, baseCurrency]);

  // The season's invitation stands before the banners of the server
  const yearRecapBannerYear = yearRecapYear ?? shownYearRecapYear;
  const yearRecapBanner = useMemo(() => (
    yearRecapBannerYear ? buildYearRecapBanner(yearRecapBannerYear) : undefined
  ), [yearRecapBannerYear]);
  const serverBanner = banners?.[0];
  const frontBanner = yearRecapBanner ?? serverBanner;
  const nextBanner = yearRecapBanner ? serverBanner : banners?.[1];
  const isClosing = frontBanner !== undefined && frontBanner.id === closingId;

  // The grown edge stays under the card that has just replaced the closed one, so only its content fades in
  const isGrownFront = frontBanner !== undefined && frontBanner.id === grownId && !isClosing;
  const shouldRenderEdge = Boolean(nextBanner) || isGrownFront;
  const isEdgeGrown = isClosing || (isGrownFront && !nextBanner);

  useHeightChange(ref, onHeightChange);

  const openYearRecap = useLastCallback((isBySelf = false) => {
    const global = getGlobal();
    if (isClosing || accountId !== selectCurrentAccountId(global) || selectIsCardAccountPending(global)) return;

    onYearRecapOpen(isBySelf);
  });

  const handleYearRecapClick = useLastCallback(() => openYearRecap());

  // A counted recap opens its stories by itself. They open once, as the wallet is noted as shown when they do. With
  // the app locked or away from the screen, or with a window over Home, the recap looks again until they can open,
  // as nothing tells when the window is closed. Its banner is there for a tap all the while.
  const openYearRecapBySelf = useLastCallback(() => {
    if (isYearRecapOpening || !getCanOpenStoriesBySelf(getGlobal(), isActive)) return;

    openYearRecap(true);
  });

  useInterval(openYearRecapBySelf, yearRecapYear && isActive ? YEAR_RECAP_SELF_OPENING_CHECK_PERIOD : undefined);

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

  return (
    <div ref={ref} className={buildClassName(styles.root, frontBanner && styles.rootFilled)}>
      {shouldRenderEdge && (
        <div key="edge" className={buildClassName(styles.edge, isEdgeGrown && styles.edgeGrown)} />
      )}
      {yearRecapBanner ? (
        <InfoBanner
          ref={yearRecapBannerRef}
          key={yearRecapBanner.id}
          banner={yearRecapBanner}
          isLoading={isYearRecapOpening}
          className={buildClassName(styles.banner, isClosing && styles.bannerClosing)}
          onActionClick={handleYearRecapClick}
          onClose={handleClose}
        />
      ) : serverBanner && (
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
