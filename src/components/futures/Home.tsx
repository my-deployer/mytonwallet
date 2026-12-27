import type { TeactNode } from '../../lib/teact/teact';
import React, {
  memo, useEffect, useLayoutEffect, useMemo, useRef,
} from '../../lib/teact/teact';
import { getActions, withGlobal } from '../../global';

import type { ApiPerpsMarketAsset, ApiPerpsMarketSection } from '../../api/types';
import type { PerpsAccountSnapshot, PerpsCurrency, PerpsState } from '../../global/types';
import type { StatusRowData } from '../common/StatusRow';

import { requestForcedReflow } from '../../lib/fasterdom/fasterdom';
import { PERPS_ONBOARDING_BANNER_ID } from '../../global/helpers/perps';
import {
  getIsPerpsWalletSwitchReason,
  isPerpsSnapshotStale,
  selectCanDepositToPerpsBalance,
  selectCurrentAccountId,
  selectCurrentAccountPerps,
  selectIsCurrentAccountViewMode,
  selectIsPerpsMarketStale,
  selectIsPerpsOnboardingExpected,
  selectPerpsCurrency,
  selectPerpsMarketAssetsById,
  selectPerpsRegionBlockReason,
  selectPerpsUnavailableReason,
  selectShouldShowPerpsOnboarding,
} from '../../global/selectors';
import buildClassName from '../../util/buildClassName';
import { animateContentShift, animateShift } from '../../util/layoutChangeAnimation';
import {
  ACTIVITY_SECTION_ID,
  buildPerpsSections,
  POSITIONS_PREVIEW_LIMIT,
  POSITIONS_SECTION_ID,
} from './helpers/buildPerpsSections';

import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import { useDeviceScreen } from '../../hooks/useDeviceScreen';
import useHeightChange from '../../hooks/useHeightChange';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import useShowTransition from '../../hooks/useShowTransition';
import useCataloguePositions from './hooks/useCataloguePositions';
import usePerpsDataOutdated from './hooks/usePerpsDataOutdated';
import usePerpsStaleness from './hooks/usePerpsStaleness';
import useStories from './hooks/useStories';

import OperationBanners from '../common/OperationBanners';
import StatusRow from '../common/StatusRow';
import Section from '../market/Section';
import ShowcaseSkeleton from '../market/ShowcaseSkeleton';
import TradeNotice from '../swap/TradeNotice';
import Skeleton from '../ui/Skeleton';
import AccountActivity from './activity/AccountActivity';
import DataStatusRow from './DataStatusRow';
import LoadError from './LoadError';
import OnboardingBanner, { ONBOARDING_BANNER_MORPH } from './OnboardingBanner';
import OnboardingButton from './OnboardingButton';
import PerpsBalanceRow from './positions/PerpsBalanceRow';
import PositionList from './positions/PositionList';
import PositionListSummary from './positions/PositionListSummary';
import { WalletStatusCard } from './StatusCard';

import marketStyles from '../market/Market.module.scss';
import futuresStyles from './Futures.module.scss';
import styles from './Home.module.scss';

const SCROLL_CONTAINER_SELECTOR = '.custom-scroll';
// Matches the transition of `.statusRow` in `Home.module.scss`
const STATUS_ROW_TRANSITION_DURATION = 200;
const STATUS_ROW_ROOM_SHIFT_DURATION = 250;

interface StateProps {
  accountId?: string;
  unavailableReason?: string;
  isViewOnly: boolean;
  canDeposit: boolean;
  assetsById?: Record<string, ApiPerpsMarketAsset>;
  marketSections?: ApiPerpsMarketSection[];
  liveContextById?: PerpsState['liveContextById'];
  isMarketLoadFailed?: true;
  isMarketStale: boolean;
  currency: PerpsCurrency;
  snapshot?: PerpsAccountSnapshot;
  isSnapshotLoadFailed?: true;
  shouldShowOnboarding: boolean;
  isOnboardingExpected: boolean;
  regionBlockReason?: ReturnType<typeof selectPerpsRegionBlockReason>;
  footnotes?: Record<string, string>;
}

function Home({
  accountId,
  unavailableReason,
  isViewOnly,
  canDeposit,
  assetsById,
  marketSections,
  liveContextById,
  isMarketLoadFailed,
  isMarketStale,
  currency,
  snapshot,
  isSnapshotLoadFailed,
  shouldShowOnboarding,
  isOnboardingExpected,
  regionBlockReason,
  footnotes,
}: StateProps) {
  const {
    loadPerpsMarket, openFuturesMarket, openFuturesSection, dismissHomeBanner,
  } = getActions();

  const lang = useLang();
  const { isPortrait } = useDeviceScreen();

  const canRead = !unavailableReason;
  const walletStatusCard = getIsPerpsWalletSwitchReason(unavailableReason) ? (
    <WalletStatusCard
      isViewOnly={unavailableReason === 'PerpsRequiresOwnWallet'}
      className={isPortrait ? styles.unavailable : undefined}
    />
  ) : undefined;
  const isSnapshotOutdated = usePerpsDataOutdated(canRead && isSnapshotLoadFailed, snapshot?.timestamp);
  const isPositionsStale = usePerpsStaleness(canRead && isPerpsSnapshotStale(snapshot), Boolean(snapshot))
    || isSnapshotOutdated;
  const amountsClassName = buildClassName(futuresStyles.dimmable, isPositionsStale && futuresStyles.stale);
  const isCatalogueStale = usePerpsStaleness(isMarketStale, Boolean(marketSections));
  // The totals count every position, while the card lists only those the catalogue can open
  const cataloguePositions = useCataloguePositions(snapshot?.positions, assetsById);

  // The onboarding appears once the history loads, so it fades in rather than pops up
  const { ref: onboardingRef, shouldRender: shouldRenderOnboarding } = useShowTransition<HTMLElement>({
    isOpen: shouldShowOnboarding,
    noMountTransition: true,
    withShouldRender: true,
    className: 'slow',
  });

  const { Stories, areStoriesOpen, openStories, closeStories } = useStories(onboardingRef);

  // The pill at the bottom repeats the onboarding, so it waits until neither the banner nor its placeholder shows
  const isOnboardingShown = shouldRenderOnboarding
    || (canRead && !isViewOnly && !snapshot && !isSnapshotLoadFailed && isOnboardingExpected);
  const shouldShowOnboardingPill = Boolean(marketSections) && !isOnboardingShown;
  const footnote = marketSections && (footnotes?.[lang.code!] ?? footnotes?.en);

  const perpsBalance = snapshot?.balanceWithdrawal?.balance ?? snapshot?.belowMinimumWithdrawalBalance;
  // Region access and the snapshot can arrive later, so the card fades in and out rather than jumps
  const { ref: balanceRef, shouldRender: shouldRenderBalance } = useShowTransition({
    isOpen: Boolean(perpsBalance || canDeposit),
    noMountTransition: true,
    withShouldRender: true,
  });
  const renderedBalance = useCurrentOrPrev(perpsBalance, true);

  const hasBannerBelowSummary = canRead && snapshot && !isViewOnly && !shouldRenderOnboarding
    && (snapshot.positions.length > 0 || snapshot.unavailableDexs.length > 0);

  const regionStatus = useMemo((): StatusRowData | undefined => regionBlockReason && {
    icon: 'lock',
    title: lang(regionBlockReason === 'PerpsRegionCloseOnly' ? '$perps_status_close_only' : '$perps_status_restricted'),
    tip: lang(regionBlockReason),
    isWarning: true,
  }, [lang, regionBlockReason]);

  // The showcase trims every section to its limit, while the "See All" screen lists all its markets
  const sections = useMemo(
    () => marketSections && buildPerpsSections(lang, marketSections, currency, liveContextById, isPortrait)
      .map((section) => ({
        ...section,
        tokens: section.tokens.slice(0, section.visibleLimit),
      })),
    [currency, isPortrait, lang, liveContextById, marketSections],
  );

  const handleMarketClick = useLastCallback((assetId: string) => {
    openFuturesMarket({ assetId });
  });

  const handleShowAllClick = useLastCallback((sectionId: string) => {
    openFuturesSection({ sectionId });
  });

  const handleShowAllPositionsClick = useLastCallback(() => {
    openFuturesSection({ sectionId: POSITIONS_SECTION_ID });
  });

  const handleShowAllActivityClick = useLastCallback(() => {
    openFuturesSection({ sectionId: ACTIVITY_SECTION_ID });
  });

  const handleMarketRetry = useLastCallback(() => {
    loadPerpsMarket({ force: true });
  });

  const handleOnboardingClose = useLastCallback(() => {
    dismissHomeBanner({ accountId: accountId!, id: PERPS_ONBOARDING_BANNER_ID });
  });

  function renderOnboarding() {
    return <OnboardingBanner ref={onboardingRef} onOpen={openStories} onClose={handleOnboardingClose} />;
  }

  function renderMarketDivider() {
    if (sections ? !sections.length : isMarketLoadFailed) return undefined;

    return <h2 className={styles.marketDivider}>{lang('Futures Market')}</h2>;
  }

  function renderBalance() {
    return shouldRenderBalance && (
      <div ref={balanceRef} className={futuresStyles.card}>
        <PerpsBalanceRow
          balance={perpsBalance ?? (canDeposit ? undefined : renderedBalance)}
          hasWithdrawal={Boolean(snapshot?.balanceWithdrawal)}
          canDeposit={canDeposit}
          isStale={isPositionsStale}
        />
      </div>
    );
  }

  // Futures need a mainnet account with an Arbitrum address, while the markets stay open to everyone
  function renderUnavailableNotice() {
    return unavailableReason && !walletStatusCard && (
      <TradeNotice message={lang(unavailableReason)} isInformational className={styles.unavailable} />
    );
  }

  function renderPositions() {
    if (unavailableReason) return walletStatusCard ?? (isPortrait ? renderUnavailableNotice() : undefined);

    // As on Android, a viewed wallet shows its card in place of the summary, and its positions under it
    if (isViewOnly) {
      return (
        <>
          <WalletStatusCard isViewOnly />
          {renderPositionList()}
          {renderBalance()}
        </>
      );
    }

    if (!snapshot) {
      if (isSnapshotLoadFailed) return renderStatusRow();

      // The placeholder takes the shape of what the snapshot is likely to show, so the block keeps its height
      return (
        <>
          {isOnboardingExpected
            ? <Skeleton className={styles.onboardingSkeleton} />
            : <PositionListSummary isLoading />}
          {renderStatusRow()}
        </>
      );
    }

    if (shouldRenderOnboarding) {
      return (
        <>
          {renderOnboarding()}
          {renderStatusRow()}
          {renderBalance()}
        </>
      );
    }

    // Without positions the summary shows only zeros, so the balance or the markets come first. A book that failed
    // to load may hold positions, and the summary tells that the totals are incomplete.
    const isIncomplete = snapshot.unavailableDexs.length > 0;
    if (!snapshot.positions.length && !isIncomplete) {
      return (
        <>
          {renderStatusRow()}
          {renderBalance()}
        </>
      );
    }

    return (
      <>
        <div className={amountsClassName}>
          <PositionListSummary
            totalEquity={snapshot.totalEquity}
            totalPnl={snapshot.totalPnl}
            totalReturnOnEquity={snapshot.totalReturnOnEquity}
            currency={currency}
            isPnlShownDifference
            isIncomplete={isIncomplete}
          />
        </div>
        {hasBannerBelowSummary && renderOperationBanner(true)}
        {renderStatusRow()}
        {renderPositionList()}
        {renderBalance()}
      </>
    );
  }

  function renderStatusRow() {
    return (
      <StatusRowTransition>
        {isSnapshotOutdated
          ? <DataStatusRow savedAt={snapshot?.timestamp} />
          : regionStatus && <StatusRow status={regionStatus} />}
      </StatusRowTransition>
    );
  }

  function renderPositionList() {
    return Boolean(cataloguePositions?.length) && (
      <div className={futuresStyles.card}>
        <PositionList
          limit={POSITIONS_PREVIEW_LIMIT}
          isStale={isPositionsStale}
          onShowAllClick={handleShowAllPositionsClick}
        />
      </div>
    );
  }

  function renderCatalogue() {
    if (!sections) {
      return isMarketLoadFailed
        ? <LoadError onRetry={handleMarketRetry} />
        : <ShowcaseSkeleton />;
    }

    return (
      <>
        {sections.map((section) => (
          <Section
            key={section.id}
            section={section}
            showAllLabel={lang('See All')}
            isStale={isCatalogueStale}
            onTokenClick={handleMarketClick}
            onShowAllClick={handleShowAllClick}
          />
        ))}
      </>
    );
  }

  // The latest trades follow the positions and the balance, above the catalogue, as Activity follows the assets on the
  // wallet screen
  function renderActivity() {
    return canRead && (
      <ResizingBlock className={styles.activity}>
        <AccountActivity isPreview onShowAllClick={handleShowAllActivityClick} />
      </ResizingBlock>
    );
  }

  function renderOperationBanner(isInPositions?: boolean) {
    return (
      <ResizingBlock
        className={buildClassName(styles.operationBannerBlock, isInPositions && styles.operationBannerBlockInPositions)}
      >
        <OperationBanners isFutures className={styles.operationBanner} />
      </ResizingBlock>
    );
  }

  if (!isPortrait) {
    return (
      <div className={buildClassName(marketStyles.slideWrapper, futuresStyles.screen)}>
        <div
          className={buildClassName(marketStyles.slide, styles.slide, 'custom-scroll')}
          data-landscape-scroll-tab="futures"
        >
          {canRead && !hasBannerBelowSummary && renderOperationBanner()}
          <ResizingBlock className={styles.positions}>
            {renderPositions()}
          </ResizingBlock>
          {renderActivity()}
          {renderMarketDivider()}
          {renderUnavailableNotice()}
          <div className={styles.catalogue}>{renderCatalogue()}</div>
          {shouldShowOnboardingPill && <OnboardingButton className={styles.onboardingPill} />}
          {footnote && <p className={styles.footnote}>{footnote}</p>}
        </div>
        {Stories && (
          <Stories
            isOpen={areStoriesOpen}
            sourceRef={onboardingRef}
            sourceMorph={ONBOARDING_BANNER_MORPH}
            onClose={closeStories}
          />
        )}
      </div>
    );
  }

  return (
    <div className={futuresStyles.screen}>
      <div className={buildClassName(futuresStyles.body, styles.body, 'custom-scroll')}>
        {canRead && !hasBannerBelowSummary && renderOperationBanner()}
        <ResizingBlock className={styles.positions}>
          {renderPositions()}
        </ResizingBlock>
        {renderActivity()}
        {renderMarketDivider()}
        <div className={styles.catalogue}>{renderCatalogue()}</div>
        {shouldShowOnboardingPill && <OnboardingButton />}
        {footnote && <p className={styles.footnote}>{footnote}</p>}
        {Stories && (
          <Stories
            isOpen={areStoriesOpen}
            sourceRef={onboardingRef}
            sourceMorph={ONBOARDING_BANNER_MORPH}
            onClose={closeStories}
          />
        )}
      </div>
    </div>
  );
}

export default memo(withGlobal((global): StateProps => {
  const accountPerps = selectCurrentAccountPerps(global);
  const isViewOnly = selectIsCurrentAccountViewMode(global);
  const regionBlockReason = selectPerpsRegionBlockReason(global, 'open');

  return {
    accountId: selectCurrentAccountId(global),
    unavailableReason: selectPerpsUnavailableReason(global),
    isViewOnly,
    assetsById: selectPerpsMarketAssetsById(global),
    marketSections: global.perps.market?.marketSections,
    liveContextById: global.perps.liveContextById,
    isMarketLoadFailed: global.perps.isMarketLoadFailed,
    isMarketStale: selectIsPerpsMarketStale(global),
    currency: selectPerpsCurrency(global),
    snapshot: accountPerps?.snapshot,
    isSnapshotLoadFailed: accountPerps?.isSnapshotLoadFailed,
    // As on Android, a viewed wallet gets its card instead of the onboarding
    shouldShowOnboarding: !isViewOnly && selectShouldShowPerpsOnboarding(global),
    isOnboardingExpected: !isViewOnly && selectIsPerpsOnboardingExpected(global),
    regionBlockReason,
    footnotes: global.futuresFootnote,
    canDeposit: selectCanDepositToPerpsBalance(global),
  };
})(Home));

// A separate component gets a new element after a rotation, so `useHeightChange` observes the block of the current layout
function ResizingBlock({ className, children }: { className: string; children: TeactNode }) {
  const ref = useRef<HTMLDivElement>();

  // The content below jumps to its new place and slides there from the old one
  const handleHeightChange = useLastCallback((prevHeight: number, nextHeight: number) => {
    for (let element = ref.current!.nextElementSibling; element; element = element.nextElementSibling) {
      animateContentShift(element as HTMLElement, SCROLL_CONTAINER_SELECTOR, prevHeight - nextHeight);
    }
  });

  useHeightChange(ref, handleHeightChange);

  return <div ref={ref} className={className}>{children}</div>;
}

function StatusRowTransition({ children }: { children?: TeactNode }) {
  const ref = useRef<HTMLDivElement>();
  const isOpen = Boolean(children);
  const renderedChildrenRef = useRef(children);
  if (isOpen) renderedChildrenRef.current = children;
  // Read when the row starts to close, while it is still in the DOM
  const closingRoomRef = useRef<{ next?: Element; size: number }>();
  const hasRenderedRef = useRef(false);

  const { shouldRender } = useShowTransition({
    ref,
    isOpen,
    withShouldRender: true,
    className: false,
    noMountTransition: true,
    closeDuration: STATUS_ROW_TRANSITION_DURATION,
  });

  useEffect(() => {
    if (isOpen || !ref.current) return;

    closingRoomRef.current = { next: ref.current.nextElementSibling ?? undefined, size: measureRoom(ref.current) };
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!hasRenderedRef.current) {
      hasRenderedRef.current = true;
      return;
    }

    if (!shouldRender) {
      const room = closingRoomRef.current;
      closingRoomRef.current = undefined;
      if (room) shiftFrom(room.next, room.size);
      return;
    }

    requestForcedReflow(() => {
      const element = ref.current;
      if (!element) return undefined;

      const size = measureRoom(element);

      return () => shiftFrom(element.nextElementSibling ?? undefined, -size);
    });
  }, [shouldRender]);

  if (!shouldRender) return undefined;

  return <div ref={ref} className={styles.statusRow}>{renderedChildrenRef.current}</div>;
}

function measureRoom(element: HTMLElement) {
  return element.offsetHeight + (parseFloat(getComputedStyle(element.parentElement!).rowGap) || 0);
}

function shiftFrom(first: Element | undefined, offset: number) {
  for (let element = first; element; element = element.nextElementSibling ?? undefined) {
    animateShift(element as HTMLElement, 0, offset, STATUS_ROW_ROOM_SHIFT_DURATION);
  }
}
