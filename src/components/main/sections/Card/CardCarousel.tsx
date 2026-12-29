import React, {
  type ElementRef,
  memo,
  useEffect,
  useMemo,
  useRef,
  useSignal,
  useState,
} from '../../../../lib/teact/teact';
import { getActions, getGlobal, withGlobal } from '../../../../global';

import type { Account } from '../../../../global/types';

import { ANIMATION_LEVEL_MED } from '../../../../config';
import {
  selectCurrentAccount,
  selectCurrentAccountId,
  selectCurrentAccountState,
  selectIs3dCardDisabled,
  selectIsContentListOpen,
  selectOpenSection,
  selectOrderedAccounts,
  selectShownCardAccountId,
} from '../../../../global/selectors';
import buildClassName from '../../../../util/buildClassName';
import { getCarouselWindowRadius, startCarouselScroll } from '../../../../util/card/carouselScroll';
import { orderBy } from '../../../../util/iteratees';
import { getScrollableContainer } from '../../helpers/scrollableContainer';

import { preloadCardArtworks } from '../../../../hooks/useCardArtwork';
import { useDeviceScreen } from '../../../../hooks/useDeviceScreen';
import useLang from '../../../../hooks/useLang';
import useLastCallback from '../../../../hooks/useLastCallback';
import { useMediaQuery } from '../../../../hooks/useMediaQuery';
import useSnapCarousel from '../../../../hooks/useSnapCarousel';
import useToggleClass from '../../../../hooks/useToggleClass';

import Card from './Card';

import styles from './CardCarousel.module.scss';

/** In the cover flow, the neighbours peek out from behind the settled card and stay mounted until a far jump ends */
const PEEKING_NEIGHBOR_RADIUS = 1;

interface OwnProps {
  ref?: ElementRef<HTMLDivElement>;
  onYieldClick: (stakingId?: string) => void;
}

interface StateProps {
  accountId: string;
  selectedId: string;
  accounts: Array<[string, Account]>;
  temporaryAccount?: Account;
  isMotionDisabled: boolean;
  /** Whether portrait Home is the open screen, rather than a section, a token or a full list over the mounted Home */
  isPortraitHomeShown: boolean;
  /** Whether the mascot of the current account's promotion rises above its card */
  hasRisingPromoMascot: boolean;
}

function CardCarousel({
  ref,
  accountId,
  selectedId,
  accounts,
  temporaryAccount,
  isMotionDisabled,
  isPortraitHomeShown,
  hasRisingPromoMascot,
  onYieldClick,
}: OwnProps & StateProps) {
  const { isPortrait } = useDeviceScreen();
  const lang = useLang();
  const rootRef = useRef<HTMLDivElement>();
  const viewportRef = useRef<HTMLDivElement>();
  const [getCardWidth, setCardWidth] = useSignal<number | undefined>();
  const hasReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const isCarouselMotionDisabled = Boolean(hasReducedMotion || isMotionDisabled);
  // Measured only while Home shows, as a hidden screen reads as scrolled to its top
  const [isAtTop, setIsAtTop] = useState(false);
  // The portrait toolbar lies over the space above the card, into which the mascot rises
  const shouldWatchScroll = isPortrait && hasRisingPromoMascot && isPortraitHomeShown;

  const shownAccounts: Array<[string, Account]> = temporaryAccount ? [[accountId, temporaryAccount]] : accounts;
  const accountIds = useMemo(() => (
    temporaryAccount ? [accountId] : accounts.map(([id]) => id)
  ), [accountId, accounts, temporaryAccount]);
  const accountIdsKey = accountIds.join('|');
  const isCoverFlow = !isPortrait && shownAccounts.length > 1;

  const getAccountIds = useLastCallback(() => accountIds);
  const getIsMotionDisabled = useLastCallback(() => isCarouselMotionDisabled);

  const handleSelectedChange = useLastCallback((id: string) => {
    getActions().showCardAccount({ accountId: id });
  });

  const handleSettle = useLastCallback((id: string) => {
    queueMicrotask(() => {
      // Without a shown card, the carousel has only aligned itself with the current account
      if (getGlobal().shownCardAccountId !== undefined) getActions().switchToCardAccount({ accountId: id });
    });
  });

  const {
    isMoving, settledIndex, getIsInWindow, repose,
  } = useSnapCarousel({
    viewportRef,
    ids: accountIds,
    selectedId,
    restartKey: isPortrait,
    windowRadius: getCarouselWindowRadius(isCoverFlow),
    settledRadius: isCoverFlow ? PEEKING_NEIGHBOR_RADIUS : 0,
    start({ onMovingChange, onSettle }) {
      const carousel = startCarouselScroll({
        root: rootRef.current!,
        viewport: viewportRef.current!,
        snapDisabledClassName: styles.snapDisabled,
        isCoverFlow,
        getAccountIds,
        getStartAccountId: getShownAccountId,
        getIsMotionDisabled,
        onSelectedChange: handleSelectedChange,
        onMovingChange,
        onSettle,
        // `Card` fits its balance to this width once the signal reports it
        onCardWidthChange: setCardWidth,
      });

      // A gesture that the previous carousel did not finish settles here
      const shownAccountId = getShownAccountId();
      if (shownAccountId !== selectCurrentAccountId(getGlobal())) onSettle(shownAccountId);

      return carousel;
    },
    onSettle: handleSettle,
  });

  useEffect(repose, [isCarouselMotionDisabled, repose]);

  useEffect(() => {
    if (!shouldWatchScroll) return undefined;

    const scrollContainer = getScrollableContainer(rootRef.current, true);
    if (!scrollContainer) return undefined;

    const update = () => setIsAtTop(scrollContainer.scrollTop <= 0);

    update();
    scrollContainer.addEventListener('scroll', update, { passive: true });
    return () => {
      scrollContainer.removeEventListener('scroll', update);
      setIsAtTop(false);
    };
  }, [shouldWatchScroll]);

  // At the top of the wallet, the toolbar's background matches the screen behind it, so the toolbar leaves it out and
  // the mascot shows whole. The toolbar's buttons stay above the mascot and take the taps where the two overlap.
  useToggleClass({
    className: 'with-clear-home-toolbar',
    isActive: shouldWatchScroll && isAtTop,
  });

  useEffect(() => {
    preloadCardArtworks(getCardNftsByDistance(getAccountIds(), accountId));
  }, [accountId, accountIdsKey, getAccountIds]);

  function renderItem([id, account]: [string, Account], index: number) {
    const isMounted = getIsInWindow(id, index);
    const isBehindNeighbor = isCoverFlow && settledIndex >= 0
      && Math.abs(index - settledIndex) > PEEKING_NEIGHBOR_RADIUS;
    const isCurrent = id === accountId;

    return (
      <div
        key={id}
        data-card-carousel-item
        className={buildClassName(styles.item, isCoverFlow && styles.coverFlowItem)}
        aria-hidden={id !== selectedId}
        aria-label={account.title}
      >
        <div
          data-card-carousel-pose
          className={buildClassName(
            styles.pose,
            isCoverFlow && styles.coverFlowPose,
            isCarouselMotionDisabled && !isCoverFlow && styles.poseStill,
            !isMounted && styles.posePlaceholder,
            !isMounted && isCoverFlow && styles.coverFlowPlaceholder,
          )}
        >
          {isMounted && (
            <Card
              accountId={id}
              isActive={isCurrent}
              isPaused={isCurrent && (isMoving || id !== selectedId)}
              isStill={isBehindNeighbor}
              getCarouselCardWidth={getCardWidth}
              onYieldClick={onYieldClick}
            />
          )}
          {isCoverFlow && <div data-card-carousel-veil className={styles.coverFlowVeil} />}
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className={styles.root} role="region" aria-label={lang('Wallets')}>
      <div ref={ref} className={styles.visibilityTarget} aria-hidden="true" />
      <div
        ref={viewportRef}
        className={buildClassName(styles.viewport, isCoverFlow && styles.coverFlowViewport, 'no-scrollbar')}
        dir="ltr"
      >
        <div className={buildClassName(styles.track, isCoverFlow && styles.coverFlowTrack)} teactFastList>
          {shownAccounts.map(renderItem)}
        </div>
      </div>
      {shownAccounts.length > 1 && !isCoverFlow && (
        <div className={styles.edges} aria-hidden="true">
          <span className={buildClassName(styles.edge, styles.edgeLeft)} />
          <span className={buildClassName(styles.edge, styles.edgeRight)} />
        </div>
      )}
    </div>
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => {
  const account = selectCurrentAccount(global);
  const accountState = selectCurrentAccountState(global);
  const mascotTop = accountState?.config?.activePromotion?.cardOverlay?.mascotIcon?.top;

  return {
    accountId: selectCurrentAccountId(global)!,
    selectedId: selectShownCardAccountId(global)!,
    accounts: selectOrderedAccounts(global),
    temporaryAccount: account?.isTemporary ? account : undefined,
    isMotionDisabled: selectIs3dCardDisabled(global) || global.settings.animationLevel === ANIMATION_LEVEL_MED,
    // In portrait a token or a full list shows instead of Home, as a section does
    isPortraitHomeShown: !selectOpenSection(global)
      && !accountState?.currentTokenId
      && !selectIsContentListOpen(global),
    hasRisingPromoMascot: Boolean(mascotTop && mascotTop > 0),
  };
})(CardCarousel));

function getShownAccountId() {
  return selectShownCardAccountId(getGlobal())!;
}

function getCardNftsByDistance(accountIds: string[], centerAccountId: string) {
  const { byAccountId } = getGlobal().settings;
  const centerIndex = accountIds.indexOf(centerAccountId);
  const accountsByDistance = orderBy(
    accountIds.map((id, index) => ({ id, distance: Math.abs(index - centerIndex) })),
    'distance',
  );

  return accountsByDistance.map(({ id }) => byAccountId[id]?.cardBackgroundNft).filter(Boolean);
}
