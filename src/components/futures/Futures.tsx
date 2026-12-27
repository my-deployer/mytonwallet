import React, { memo, useEffect } from '../../lib/teact/teact';
import { getActions, withGlobal } from '../../global';

import type { PerpsNavigation } from '../../global/types';

import {
  selectCanReadPerps, selectCurrentAccountId, selectCurrentAccountPerps, selectCurrentAccountPerpsPosition,
  selectIsTransportEnabled,
} from '../../global/selectors';
import captureEscKeyListener from '../../util/captureEscKeyListener';
import resolveSlideTransitionName from '../../util/resolveSlideTransitionName';
import { onApiReady } from '../../api';
import { getIsMarketSection } from './helpers/buildPerpsSections';
import { PERPS_REFRESH_INTERVAL } from './helpers/perpsRefresh';

import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import useHideHomeToolbar from '../../hooks/useHideHomeToolbar';
import useHistoryBack from '../../hooks/useHistoryBack';
import useIsPageVisible from '../../hooks/useIsPageVisible';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import usePolling from '../../hooks/usePolling';
import useTimeout from '../../hooks/useTimeout';
import usePerpsSnapshotPolling from './hooks/usePerpsSnapshotPolling';

import Transition from '../ui/Transition';
import Home from './Home';
import MarketCard from './MarketCard';
import PositionCard from './PositionCard';
import SectionList from './SectionList';

import styles from './Futures.module.scss';

interface OwnProps {
  isActive?: boolean;
}

interface StateProps {
  screen: PerpsNavigation['screen'];
  assetId?: string;
  sectionId?: string;
  canRead: boolean;
  isTransportEnabled: boolean;
  historyFallbackAccountId?: string;
  hasSnapshot: boolean;
  hasPosition: boolean;
}

// Deeper screens get larger keys, so the slide transition plays forward when the user goes deeper
const enum Slide {
  Home,
  Section,
  Market,
  Position,
}

const SLIDE_BY_SCREEN: Record<PerpsNavigation['screen'], Slide> = {
  home: Slide.Home,
  section: Slide.Section,
  market: Slide.Market,
  position: Slide.Position,
};

function Futures({
  isActive, screen, assetId, sectionId, canRead, isTransportEnabled, historyFallbackAccountId, hasSnapshot, hasPosition,
}: OwnProps & StateProps) {
  const {
    closeFuturesScreen, switchToWallet, loadPerpsMarket, loadPerpsHistory, reconcilePerpsOperations,
    openFuturesPosition, openFuturesMarket, watchPerpsPrices,
  } = getActions();

  const lang = useLang();
  const isHomeScreen = screen === 'home';
  const isMarketListScreen = screen === 'section' && getIsMarketSection(sectionId!);
  // The screen being left keeps its market or section while it slides out
  const renderedAssetId = useCurrentOrPrev(assetId, true);
  const renderedSectionId = useCurrentOrPrev(sectionId, true);

  // The positions refresh only while the section is on screen, and the catalogue refreshes together with them
  usePerpsSnapshotPolling(isActive && canRead);
  // Section titles and descriptions come translated from the backend. A wallet without Futures still browses markets.
  usePolling(loadPerpsMarket, isActive, undefined, [lang.code], 'hide');

  // The prices of every market stream while the section is on screen, including in a window without focus
  const isPageVisible = useIsPageVisible();
  const isWatchingPrices = Boolean(isActive && isPageVisible);
  useEffect(() => {
    if (!isWatchingPrices) return undefined;

    const watch = () => watchPerpsPrices({ isWatching: true });
    watch();
    // A replacement API worker starts without the subscriptions of the screen that is still open
    const stopListening = onApiReady(watch);
    return () => {
      stopListening();
      watchPerpsPrices({ isWatching: false });
    };
  }, [isWatchingPrices]);

  // A silent subscription needs one explicit read so a failed first load offers a retry
  useTimeout(
    loadPerpsHistory,
    isWatchingPrices && historyFallbackAccountId ? PERPS_REFRESH_INTERVAL : undefined,
    [historyFallbackAccountId],
  );

  const refreshAccount = useLastCallback(() => {
    if (!isTransportEnabled) loadPerpsHistory();
    reconcilePerpsOperations();
  });

  usePolling(refreshAccount, isActive && canRead, PERPS_REFRESH_INTERVAL, [lang.code, isTransportEnabled], 'hide');

  // The market and the position are two states of one screen, so a position that opens, even on another device, or
  // closes switches between them. The last complete snapshot without the position means it has closed.
  useEffect(() => {
    if (!assetId) return;

    if (screen === 'market' && hasPosition) {
      openFuturesPosition({ assetId });
    } else if (screen === 'position' && hasSnapshot && !hasPosition) {
      openFuturesMarket({ assetId });
    }
  }, [assetId, hasPosition, hasSnapshot, screen]);

  const handleBack = useLastCallback(() => {
    if (isHomeScreen) {
      switchToWallet();
    } else {
      closeFuturesScreen();
    }
  });

  useHideHomeToolbar(Boolean(isActive && !isHomeScreen && !isMarketListScreen));

  useHistoryBack({ isActive, onBack: switchToWallet });
  useHistoryBack({ isActive: isActive && !isHomeScreen, onBack: closeFuturesScreen });
  // A market opened from a section is one level deeper, so Back returns to the section before the home screen
  useHistoryBack({ isActive: isActive && screen !== 'section' && sectionId !== undefined, onBack: closeFuturesScreen });

  useEffect(
    () => (isActive ? captureEscKeyListener(handleBack) : undefined),
    [isActive],
  );

  function renderSlide(isSlideActive: boolean, _: boolean, currentKey: Slide) {
    const isScreenActive = isActive && isSlideActive;

    switch (currentKey) {
      case Slide.Home:
        return <Home />;
      case Slide.Section:
        return <SectionList sectionId={renderedSectionId!} isActive={isScreenActive} onBackClick={handleBack} />;
      case Slide.Market:
        return <MarketCard assetId={renderedAssetId!} isActive={isScreenActive} onBackClick={handleBack} />;
      case Slide.Position:
        return <PositionCard assetId={renderedAssetId!} isActive={isScreenActive} onBackClick={handleBack} />;
    }
  }

  return (
    <Transition
      // A hidden section switches its slides instantly, so nothing animates behind another section
      name={isActive ? resolveSlideTransitionName() : 'none'}
      activeKey={SLIDE_BY_SCREEN[screen]}
      className={styles.root}
    >
      {renderSlide}
    </Transition>
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => {
  const { screen, assetId, sectionId } = global.perps.navigation;
  const perps = selectCurrentAccountPerps(global);
  const canRead = selectCanReadPerps(global);
  const isTransportEnabled = selectIsTransportEnabled(global);

  return {
    screen,
    assetId,
    sectionId,
    canRead,
    isTransportEnabled,
    historyFallbackAccountId: isTransportEnabled && canRead && (!perps?.history?.fetchedAt || perps.history.isRestored)
      ? selectCurrentAccountId(global) : undefined,
    hasSnapshot: Boolean(perps?.snapshot),
    hasPosition: Boolean(assetId && selectCurrentAccountPerpsPosition(global, assetId)),
  };
})(Futures));
