import React, {
  type ElementRef, memo, onFullyIdle, useEffect, useMemo, useRef, useState,
} from '../../lib/teact/teact';
import { getActions, getGlobal, withGlobal } from '../../global';

import type { ApiChain } from '../../api/types';
import type { Account } from '../../global/types';
import type { TabWithProperties } from '../ui/TabList';

import {
  selectCurrentAccount,
  selectCurrentAccountId,
  selectFundChain,
  selectFundChains,
  selectFundOnRampChains,
  selectHasMultipleAccounts,
  selectIsCurrentAccountReadOnly,
  selectIsCurrentAccountViewMode,
  selectIsSwapDisabled,
} from '../../global/selectors';
import buildClassName from '../../util/buildClassName';
import { getChainTitle } from '../../util/chain';
import { getIsTextField } from '../../util/domEvents';
import { QR_STAGE_SELECTOR, startChainPager } from '../../util/fund/chainPager';
import getTestId from '../../util/getTestId';
import { getFocusableElements } from '../../util/trapFocus';
import { IS_TOUCH_ENV } from '../../util/windowEnvironment';

import useFlag from '../../hooks/useFlag';
import { useHotkeys } from '../../hooks/useHotkeys';
import useIsMotionDisabled from '../../hooks/useIsMotionDisabled';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import useSnapCarousel from '../../hooks/useSnapCarousel';

import AccountSwitcherPill from '../common/AccountSwitcherPill';
import { getIsMenuBackdropOpen } from '../ui/MenuBackdrop';
import { getIsInTopModal } from '../ui/Modal';
import ModalHeader from '../ui/ModalHeader';
import TabList from '../ui/TabList';
import Address from './content/Address';
import ChainArtwork from './content/ChainArtwork';
import QrArrows from './content/QrArrows';

import tabStyles from '../common/ChainTabs.module.scss';
import styles from './Content.module.scss';

interface StateProps {
  accountId: string;
  accountTitle?: string;
  hasMultipleAccounts?: boolean;
  accountChains?: Account['byChain'];
  chains: ApiChain[];
  chain: ApiChain;
  isLedger?: boolean;
  isViewMode: boolean;
  isTestnet?: boolean;
  selectedExplorerIds?: Partial<Record<ApiChain, string>>;
  isSwapAllowed: boolean;
  onRampChains: ReadonlySet<ApiChain>;
  animationLevel: number;
}

type OwnProps = {
  isOpen?: boolean;
  title: string;
  onAccountSwitcherClick: NoneToVoidFunction;
  onClose?: NoneToVoidFunction;
};

function Content({
  isOpen,
  title,
  accountId,
  accountTitle,
  hasMultipleAccounts,
  accountChains,
  chains,
  chain,
  isLedger,
  isViewMode,
  animationLevel,
  isTestnet,
  selectedExplorerIds,
  isSwapAllowed,
  onRampChains,
  onAccountSwitcherClick,
  onClose,
}: StateProps & OwnProps) {
  const { setReceiveActiveTab, switchReceiveChain, moveFundChain } = getActions();

  const lang = useLang();
  const chainStageRef = useRef<HTMLDivElement>();
  const pagerRef = useRef<HTMLDivElement>();
  const artworkLayerRef = useRef<HTMLDivElement>();
  const qrArrowsRef = useRef<HTMLDivElement>();
  const qrItemsRef = useRef<Partial<Record<ApiChain, ElementRef<HTMLDivElement>>>>({});
  const focusIndexRef = useRef<number>();
  const isMotionDisabled = useIsMotionDisabled(animationLevel);

  const tabs = useMemo(() => getChainTabs(chains), [chains]);
  const hasSeveralChains = chains.length > 1;
  const hasQrArrows = hasSeveralChains && !IS_TOUCH_ENV;
  const chainIndex = chains.indexOf(chain);

  const visualChains = useMemo(() => (lang.isRtl ? [...chains].reverse() : chains), [chains, lang.isRtl]);
  const visualChainsKey = visualChains.join('|');
  const shownPageIndex = visualChains.indexOf(chain);
  const [leavingChain, setLeavingChain] = useState<ApiChain>();
  const [areNeighbourQrCodesDrawn, markNeighbourQrCodesDrawn, unmarkNeighbourQrCodesDrawn] = useFlag();

  const getIsMotionDisabled = useLastCallback(() => isMotionDisabled);

  const handleSwitchTab = useLastCallback((id: ApiChain) => {
    setReceiveActiveTab({ chain: id });
  });

  const handleReorder = useLastCallback((movedChain: ApiChain, targetChain: ApiChain) => {
    moveFundChain({ chain: movedChain, targetChain });
  });

  const switchChainBy = useLastCallback((step: 1 | -1) => {
    switchReceiveChain({ step });
  });

  const getIsKeyboardEnabled = useLastCallback(() => Boolean(
    isOpen && getIsInTopModal(pagerRef.current!) && !getIsMenuBackdropOpen() && !getGlobal().isAppLockActive,
  ));

  const switchChainByKey = useLastCallback((e: KeyboardEvent, step: 1 | -1) => {
    if ((e.target as HTMLElement).closest('[role="tablist"]') || !getIsKeyboardEnabled()) return;

    e.preventDefault();

    const shownPage = pagerRef.current!.children[shownPageIndex] as HTMLElement;
    const focusIndex = getFocusableElements(shownPage).indexOf(document.activeElement as HTMLElement);
    if (focusIndex >= 0) focusIndexRef.current = focusIndex;

    switchChainBy(step);
  });

  useHotkeys(useMemo(() => (isOpen && hasSeveralChains ? {
    ArrowLeft: (e: KeyboardEvent) => switchChainByKey(e, lang.isRtl ? 1 : -1),
    ArrowRight: (e: KeyboardEvent) => switchChainByKey(e, lang.isRtl ? -1 : 1),
  } : undefined), [hasSeveralChains, isOpen, lang.isRtl, switchChainByKey]));

  useEffect(() => {
    const focusIndex = focusIndexRef.current;
    const shownPage = pagerRef.current?.children[shownPageIndex] as HTMLElement | undefined;
    if (focusIndex === undefined || !shownPage) return;

    const focusableElements = getFocusableElements(shownPage);
    if (!focusableElements.length) return;

    focusIndexRef.current = undefined;
    (focusableElements[focusIndex] ?? focusableElements[0]).focus({ preventScroll: true });
  });

  const { getIsInWindow } = useSnapCarousel({
    viewportRef: pagerRef,
    ids: visualChains,
    selectedId: chain,
    isDragDisabled: !hasSeveralChains,
    getIsDragTarget: getIsQrStage,
    start(handlers) {
      if (!pagerRef.current || !artworkLayerRef.current) return undefined;

      return startChainPager({
        viewport: pagerRef.current,
        artworkLayer: artworkLayerRef.current,
        arrows: qrArrowsRef.current,
        snapDisabledClassName: styles.chainPagerSnapDisabled,
        chains: visualChains,
        startChain: chain,
        getQrItem: (id) => qrItemsRef.current[id]?.current,
        getIsMotionDisabled,
        onSelectedChange: (id) => setReceiveActiveTab({ chain: id }, { forceOnHeavyAnimation: true }),
        onLeavingChainChange: setLeavingChain,
        ...handlers,
      });
    },
  });

  useEffect(() => {
    if (!isOpen) {
      unmarkNeighbourQrCodesDrawn();
      return undefined;
    }

    let isCancelled = false;
    onFullyIdle(() => {
      if (!isCancelled) markNeighbourQrCodesDrawn();
    });

    return () => {
      isCancelled = true;
    };
  }, [isOpen, markNeighbourQrCodesDrawn, unmarkNeighbourQrCodesDrawn]);

  function getIsChainDrawn(pageChain: ApiChain, index: number) {
    return getIsInWindow(pageChain, index) || pageChain === leavingChain;
  }

  function renderPage(pageChain: ApiChain, index: number) {
    const isShown = pageChain === chain;
    qrItemsRef.current[pageChain] ??= { current: undefined };

    return (
      <div
        key={pageChain}
        className={buildClassName(styles.chainPage, 'custom-scroll no-scrollbar')}
        dir={lang.isRtl ? 'rtl' : undefined}
        inert={!isShown}
        aria-hidden={!isShown || undefined}
      >
        {getIsChainDrawn(pageChain, index) && (
          <Address
            chain={pageChain}
            qrItemRef={qrItemsRef.current[pageChain]}
            isActive={isOpen && isShown}
            isQrShown={Boolean(isOpen && (isShown || areNeighbourQrCodesDrawn))}
            isLedger={isLedger}
            isViewMode={isViewMode}
            address={accountChains?.[pageChain]?.address ?? ''}
            hasQrArrows={hasQrArrows}
            isTestnet={isTestnet}
            selectedExplorerId={selectedExplorerIds?.[pageChain]}
            isSwapAllowed={isSwapAllowed}
            isOnRampAllowed={onRampChains.has(pageChain)}
            onClose={onClose}
          />
        )}
      </div>
    );
  }

  function renderHeaderRow() {
    return (
      <>
        {hasMultipleAccounts && (
          <AccountSwitcherPill
            accountId={accountId}
            title={accountTitle}
            className={styles.accountPillOnArtwork}
            onClick={onAccountSwitcherClick}
          />
        )}
        {hasSeveralChains ? (
          <TabList
            isActive={isOpen}
            tabs={tabs}
            activeTab={chainIndex}
            className={buildClassName(tabStyles.tabs, tabStyles.tabsOnArtwork)}
            overlayClassName={buildClassName(tabStyles.tabsOverlay, tabStyles.tabsOverlayOnArtwork)}
            getIsKeyboardEnabled={getIsKeyboardEnabled}
            onSwitchTab={handleSwitchTab}
            onReorder={handleReorder}
          />
        ) : (
          <span className={styles.headerRowTitle}>{title}</span>
        )}
      </>
    );
  }

  if (!chains.length) {
    return undefined;
  }

  const hasHeaderRow = hasSeveralChains || hasMultipleAccounts;

  return (
    <>
      <ModalHeader
        title={hasHeaderRow ? renderHeaderRow() : title}
        titleClassName={hasHeaderRow ? styles.headerRow : undefined}
        titleTestId={getTestId('receive_title')}
        className={styles.receiveHeader}
        closeClassName={styles.closeOnArtwork}
        onClose={onClose}
      />
      <div ref={chainStageRef} className={styles.chainStage}>
        <div ref={artworkLayerRef} className={styles.artworkLayer} teactFastList>
          {visualChains.map((item, index) => (
            <div key={item} className={styles.artworkPage}>
              {getIsChainDrawn(item, index) && <ChainArtwork chain={item} />}
            </div>
          ))}
        </div>
        <div
          ref={pagerRef}
          className={buildClassName(styles.chainPager, hasSeveralChains && styles.chainPagerSwipeable, 'no-scrollbar')}
          dir="ltr"
          teactFastList
          onMouseDown={handlePagerMouseDown}
          onKeyDown={handlePagerKeyDown}
        >
          {visualChains.map(renderPage)}
        </div>
        {hasQrArrows && (
          <QrArrows
            ref={qrArrowsRef}
            stageRef={chainStageRef}
            pagerRef={pagerRef}
            shownPageIndex={shownPageIndex}
            pagesKey={visualChainsKey}
            hasPrevious={chainIndex > 0}
            hasNext={chainIndex < chains.length - 1}
            onSwitch={switchChainBy}
          />
        )}
      </div>
    </>
  );
}

export default memo(
  withGlobal<OwnProps>((global): StateProps => {
    const account = selectCurrentAccount(global);
    const chains = selectFundChains(global);

    return {
      accountId: selectCurrentAccountId(global)!,
      accountTitle: account?.title,
      hasMultipleAccounts: selectHasMultipleAccounts(global),
      accountChains: account?.byChain,
      chains,
      chain: selectFundChain(global, chains),
      isLedger: account?.type === 'hardware',
      isViewMode: selectIsCurrentAccountViewMode(global),
      animationLevel: global.settings.animationLevel,
      isTestnet: global.settings.isTestnet,
      selectedExplorerIds: global.settings.selectedExplorerIds,
      onRampChains: selectFundOnRampChains(global),
      isSwapAllowed: !selectIsSwapDisabled(global) && !selectIsCurrentAccountReadOnly(global),
    };
  },
  (global, _, stickToFirst) => stickToFirst(selectCurrentAccountId(global)))(Content),
);

function getChainTabs(chains: ApiChain[]): TabWithProperties<ApiChain>[] {
  return chains.map((chain) => ({
    id: chain,
    title: getChainTitle(chain),
    className: buildClassName(tabStyles.tab, tabStyles.tabOnArtwork),
  }));
}

function getIsQrStage(target: HTMLElement) {
  return Boolean(target.closest(QR_STAGE_SELECTOR));
}

// Safari would scroll the pages on its own after a mouse press that leaves them
function handlePagerMouseDown(e: React.MouseEvent<HTMLDivElement>) {
  if (e.button === 0) e.preventDefault();
}

function handlePagerKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !getIsTextField(e.target as HTMLElement)) {
    e.preventDefault();
  }
}
