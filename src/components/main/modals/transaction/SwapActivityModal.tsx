import React, { memo, useEffect, useMemo, useState } from '../../../../lib/teact/teact';
import { getActions, getGlobal, withGlobal } from '../../../../global';

import type {
  ApiChain, ApiSwapActivity, ApiSwapAsset, ApiSwapRouteOperation, ApiTokenWithPrice,
} from '../../../../api/types';
import type { OperationStepState } from '../../../../global/helpers/operationDisplay';
import type { Account, AccountState, Theme } from '../../../../global/types';

import {
  ANIMATED_STICKER_TINY_ICON_PX,
  ANIMATION_END_DELAY,
  ANIMATION_LEVEL_MIN,
} from '../../../../config';
import {
  selectCurrentAccount,
  selectCurrentAccountState,
  selectIsCurrentAccountReadOnly,
  selectSwapByBackendId,
} from '../../../../global/selectors';
import { getSwapTitle } from '../../../../util/activities';
import buildClassName from '../../../../util/buildClassName';
import { getIsSupportedChain } from '../../../../util/chain';
import { formatFullDay, formatTime } from '../../../../util/dateFormat';
import { shareUrl } from '../../../../util/share';
import {
  getRouteHopActivity, getRouteHopDisplays, getShownRoute, getSwapDisplay,
} from '../../../../util/swap/route';
import { getSwapTransactionIdRows } from '../../../../util/swap/transactionIds';
import { getViewTransactionUrl } from '../../../../util/url';
import { ANIMATED_STICKERS_PATHS } from '../../../ui/helpers/animatedAssets';
import { getRouteStepState, getSwapActivityStatus } from './helpers/swapActivity';

import useAppTheme from '../../../../hooks/useAppTheme';
import { useDeviceScreen } from '../../../../hooks/useDeviceScreen';
import useLang from '../../../../hooks/useLang';
import useLastCallback from '../../../../hooks/useLastCallback';
import usePrevDuringAnimation from '../../../../hooks/usePrevDuringAnimation';

import AnimatedIconWithPreview from '../../../ui/AnimatedIconWithPreview';
import Modal, { CLOSE_DURATION, CLOSE_DURATION_PORTRAIT } from '../../../ui/Modal';
import ModalHeader from '../../../ui/ModalHeader';
import TabList from '../../../ui/TabList';
import Transition from '../../../ui/Transition';
import SwapActivityContent from './SwapActivityContent';
import SwapRouteOverview from './SwapRouteOverview';
import SwapRouteStepPreview from './SwapRouteStepPreview';

import tabStyles from '../../../common/ChainTabs.module.scss';
import modalStyles from '../../../ui/Modal.module.scss';
import styles from './TransactionModal.module.scss';

type StateProps = {
  accountChains?: Account['byChain'];
  activity?: ApiSwapActivity;
  /** Where the swaps of a route are looked up */
  activities?: AccountState['activities'];
  /** The operation of the shown route, on the device that runs it */
  routeOperation?: ApiSwapRouteOperation;
  swapTokensByTokenId?: Record<string, ApiSwapAsset>;
  tokensByTokenId?: Record<string, ApiTokenWithPrice>;
  theme: Theme;
  isSwapDisabled?: boolean;
  isSensitiveDataHidden?: true;
  isTestnet?: boolean;
  selectedExplorerIds?: Partial<Record<ApiChain, string>>;
};

/** What the header tells: of the swap itself, or of the tab that is open on a route */
interface HeaderInfo {
  title: string;
  titleBadge?: string;
  isTitleBadgeWarning?: boolean;
  isPending?: boolean;
  /** When the swap was made. A step that did not start tells what it waits for instead. */
  subtitle?: string;
}

/** The first tab of a route is its overview, and the others are its steps in order */
const OVERVIEW_TAB = 0;

const STEP_TAB_CLASS_NAMES: Partial<Record<OperationStepState, string>> = {
  pending: styles.stepTab_pending,
  active: styles.stepTab_active,
  needsAction: styles.stepTab_needsAction,
};

function SwapActivityModal({
  activity: currentActivity,
  activities,
  routeOperation,
  tokensByTokenId,
  swapTokensByTokenId,
  theme,
  accountChains,
  isSwapDisabled,
  isSensitiveDataHidden,
  isTestnet,
  selectedExplorerIds,
}: StateProps) {
  const { closeActivityInfo, fetchSwapRouteHops, showTokenActivity } = getActions();

  const lang = useLang();
  const { isPortrait } = useDeviceScreen();

  // Kept until the modal closes, so that a route that stops meanwhile leaves the user at the step they look at
  const [openTab, setOpenTab] = useState<{ operationId: string; index: number }>();
  // Another swap took over the one the route was opened on, and the row left tells of an exchange that never was
  const isTakenOver = Boolean(openTab && currentActivity?.isReplaced && !currentActivity.route);
  const activity = isTakenOver ? undefined : currentActivity;
  const isOpen = Boolean(activity);
  const animationLevel = getGlobal().settings.animationLevel;
  const animationDuration = animationLevel === ANIMATION_LEVEL_MIN
    ? 0
    : (isPortrait ? CLOSE_DURATION_PORTRAIT : CLOSE_DURATION) + ANIMATION_END_DELAY;
  const renderedActivity = usePrevDuringAnimation(activity, animationDuration);
  const appTheme = useAppTheme(theme);

  const id = renderedActivity?.id;
  const route = renderedActivity && getShownRoute(renderedActivity);

  const routeTab = openTab && openTab.operationId === renderedActivity?.route?.operationId ? openTab.index : undefined;
  const activeTab = routeTab ?? OVERVIEW_TAB;

  const hops = useMemo(() => route && getRouteHopDisplays(route), [route]);
  const hopActivities = useMemo(() => route?.hops.map(({ swapId }, index) => (
    getRouteHopActivity(renderedActivity!, index, getHopSwap(activities, swapId))
  )), [activities, renderedActivity, route]);

  // The one swap the modal shows: a plain one, or that of the open step. None on the overview and on a step without one.
  let shownSwap: ApiSwapActivity | undefined;
  if (hopActivities) {
    shownSwap = activeTab === OVERVIEW_TAB ? undefined : hopActivities[activeTab - 1];
  } else if (renderedActivity) {
    shownSwap = routeTab === undefined
      ? renderedActivity
      : getSwapOfStoppedRoute(renderedActivity, activities, routeTab);
  }

  const isWaitingForUser = routeOperation?.state === 'needsAuthorization';

  const tabs = useMemo(() => hops && [
    { id: OVERVIEW_TAB, title: lang('Overview') },
    ...hops.map(({ state }, index) => ({
      id: index + 1,
      title: lang('Step %number%', index + 1),
      className: route!.state === 'running'
        ? buildClassName(styles.stepTab, STEP_TAB_CLASS_NAMES[getRouteStepState(state, isWaitingForUser)])
        : undefined,
    })),
  ], [hops, isWaitingForUser, lang, route]);

  const handleClose = useLastCallback(() => {
    closeActivityInfo({ id: id! });
  });

  const handleCloseAnimationEnd = useLastCallback(() => {
    setOpenTab(undefined);
  });

  const handleSwitchTab = useLastCallback((index: number) => {
    setOpenTab({ operationId: route!.operationId, index });
  });

  const handleTokenClick = useLastCallback((tokenId: string) => {
    handleClose();
    showTokenActivity({ tokenId });
  });

  const swapTransactionInfo = shownSwap ? getSwapTransactionIdRows(shownSwap)[0] : undefined;
  const swapChain = swapTransactionInfo?.chain && getIsSupportedChain(swapTransactionInfo.chain)
    ? swapTransactionInfo.chain
    : undefined;

  const handleShareClick = useLastCallback(() => {
    if (!swapChain || !swapTransactionInfo?.hash) return;

    const url = getViewTransactionUrl(swapChain, swapTransactionInfo.hash, isTestnet);
    void shareUrl(url);
  });

  const takenOverId = isTakenOver ? currentActivity!.id : undefined;
  useEffect(() => {
    if (takenOverId) closeActivityInfo({ id: takenOverId });
  }, [takenOverId]);

  const operationId = route?.operationId;
  useEffect(() => {
    if (!operationId) return;
    setOpenTab((current) => (
      current?.operationId === operationId ? current : { operationId, index: OVERVIEW_TAB }
    ));
  }, [operationId]);

  // A route that stops under the user may name the swap of a step the store has not seen, which the details go on with
  const revision = route || routeTab !== undefined ? renderedActivity?.route?.revision : undefined;
  // Opening a tab asks again for what an earlier request did not bring
  useEffect(() => {
    if (isOpen && revision !== undefined) fetchSwapRouteHops({ id: id! });
  }, [activeTab, id, isOpen, revision]);

  function getHeaderInfo(): HeaderInfo | undefined {
    if (!renderedActivity) return undefined;

    if (shownSwap) {
      return {
        ...getSwapActivityStatus(lang, shownSwap, accountChains),
        subtitle: formatDate(shownSwap.timestamp),
      };
    }

    if (activeTab === OVERVIEW_TAB) {
      const { isPending, isOnHold } = getSwapDisplay(renderedActivity);

      return {
        title: getSwapTitle(renderedActivity, lang),
        ...(isOnHold ? { titleBadge: lang('On Hold'), isTitleBadgeWarning: true } : { isPending }),
        subtitle: formatDate(renderedActivity.timestamp),
      };
    }

    const { state } = hops![activeTab - 1];
    if (state === 'done') return { title: lang('Swapped') };
    if (state === 'running') return { title: lang('Swapping'), isPending: true };

    let subtitle: string | undefined;
    // The device that signs the steps by itself asks nothing of the user between them
    if (state === 'ready' && (!routeOperation || isWaitingForUser)) {
      subtitle = lang('$swap_route_needs_confirmation');
    } else if (activeTab > 1) {
      subtitle = lang('Starts after step %number%', activeTab - 1);
    }

    return { title: lang('Step %number%', activeTab), subtitle };
  }

  function formatDate(timestamp: number) {
    return timestamp ? `${formatFullDay(lang.code!, timestamp)}, ${formatTime(timestamp)}` : undefined;
  }

  const { title, titleBadge, isTitleBadgeWarning, isPending, subtitle } = getHeaderInfo() ?? {};

  const modalTitle = useMemo(() => (
    <div className={styles.transactionHeader}>
      <div className={styles.headerTitle}>
        {title}
        {isPending && (
          <AnimatedIconWithPreview
            play={isOpen}
            size={ANIMATED_STICKER_TINY_ICON_PX}
            nonInteractive
            noLoop={false}
            tgsUrl={ANIMATED_STICKERS_PATHS[appTheme].iconClock}
            previewUrl={ANIMATED_STICKERS_PATHS[appTheme].preview.iconClock}
          />
        )}
        {!!titleBadge && (
          <span className={buildClassName(styles.headerTitle__badge, isTitleBadgeWarning && styles.warning)}>
            {titleBadge}
          </span>
        )}
      </div>
      {!!subtitle && <div className={styles.headerDate}>{subtitle}</div>}
    </div>
  ), [appTheme, isOpen, isPending, isTitleBadgeWarning, subtitle, title, titleBadge]);

  const tokenProps = { swapTokensByTokenId, tokensByTokenId, isSensitiveDataHidden, onTokenClick: handleTokenClick };

  function renderSwap(swap: ApiSwapActivity, isActive: boolean, isRouteStep?: boolean) {
    return (
      <SwapActivityContent
        {...tokenProps}
        activity={swap}
        isActive={isActive}
        isRouteStep={isRouteStep}
        accountChains={accountChains}
        isSwapDisabled={isSwapDisabled}
        isTestnet={isTestnet}
        selectedExplorerIds={selectedExplorerIds}
        onClose={handleClose}
      />
    );
  }

  function renderTab(isActive: boolean, isFrom: boolean, currentTab: number) {
    if (currentTab === OVERVIEW_TAB) {
      return (
        <SwapRouteOverview
          {...tokenProps}
          activity={renderedActivity!}
          route={route!}
          operation={routeOperation}
          isSwapDisabled={isSwapDisabled}
          onClose={handleClose}
        />
      );
    }

    const hopActivity = hopActivities![currentTab - 1];
    if (hopActivity) return renderSwap(hopActivity, isOpen && isActive, true);

    const hop = hops![currentTab - 1];

    return (
      <SwapRouteStepPreview
        {...tokenProps}
        hop={hop}
        isLoading={hop.state === 'running' || hop.state === 'done'}
      />
    );
  }

  return (
    <Modal
      hasCloseButton
      isOpen={isOpen}
      dialogClassName={route && styles.modalDialog}
      contentClassName={route && styles.routeContent}
      onClose={handleClose}
      onCloseAnimationEnd={handleCloseAnimationEnd}
    >
      <ModalHeader
        title={modalTitle}
        className={styles.modalTitle}
        onShareClick={swapChain && swapTransactionInfo?.hash ? handleShareClick : undefined}
        onClose={handleClose}
      />
      {tabs ? (
        <>
          <TabList
            isActive={isOpen}
            tabs={tabs}
            activeTab={activeTab}
            className={tabStyles.tabs}
            overlayClassName={tabStyles.tabsOverlay}
            isKeyboardNavigable
            onSwitchTab={handleSwitchTab}
          />
          <Transition
            activeKey={activeTab}
            name="semiFade"
            className={styles.routeTransition}
            slideClassName={buildClassName(modalStyles.transitionSlide, styles.routeSlide, 'custom-scroll')}
          >
            {renderTab}
          </Transition>
        </>
      ) : shownSwap && renderSwap(shownSwap, isOpen)}
    </Modal>
  );
}

export default memo(
  withGlobal((global): StateProps => {
    const accountState = selectCurrentAccountState(global);
    const account = selectCurrentAccount(global);
    const { isSwapDisabled } = global.restrictions;
    const { theme, isSensitiveDataHidden, isTestnet } = global.settings;

    const id = accountState?.currentActivityId;
    const currentActivity = id ? accountState?.activities?.byId[id] : undefined;
    const activity = currentActivity?.kind === 'swap' ? currentActivity : undefined;
    const routeOperation = activity?.route
      ? accountState?.operations?.find((operation) => operation.id === activity.route!.operationId)
      : undefined;

    return {
      activity,
      activities: activity?.route ? accountState?.activities : undefined,
      routeOperation: routeOperation?.kind === 'swapRoute' ? routeOperation : undefined,
      swapTokensByTokenId: global.swapTokenInfo?.byTokenId,
      tokensByTokenId: global.tokenInfo.byTokenId,
      theme,
      accountChains: account?.byChain,
      isSwapDisabled: isSwapDisabled || isTestnet || selectIsCurrentAccountReadOnly(global),
      isSensitiveDataHidden,
      isTestnet,
      selectedExplorerIds: global.settings.selectedExplorerIds,
    };
  })(SwapActivityModal),
);

/**
 * The swap the modal goes on with once the route it shows stops, and its steps are separate swaps again: that of the open
 * step, or else of the last step that has one
 */
function getSwapOfStoppedRoute(
  activity: ApiSwapActivity, activities: AccountState['activities'], routeTab: number,
) {
  const swaps = activity.route!.hops.map(({ swapId }, index) => (
    index === 0 ? activity : getHopSwap(activities, swapId)
  ));

  return swaps[routeTab - 1] ?? swaps.filter(Boolean).at(-1);
}

function getHopSwap(activities: AccountState['activities'], swapId?: string) {
  return activities && swapId ? selectSwapByBackendId(activities, swapId) : undefined;
}
