import type { TeactNode } from '../../lib/teact/teact';
import React, {
  memo, useEffect, useLayoutEffect, useMemo, useRef, useState,
} from '../../lib/teact/teact';
import { getActions, withGlobal } from '../../global';

import type { ApiOperation, ApiPerpsMarketAsset, ApiPerpsOperation, ApiPerpsQuote } from '../../api/types';
import type { PerpsStoppedProceedsWithdrawal, PerpsUncertainStep } from '../../global/helpers/perps';
import type { OperationBannerScope } from '../../global/selectors';
import type { AnimationLevel, PerpsCurrency, PerpsOperationReceipt } from '../../global/types';

import { ANIMATION_LEVEL_MIN, NO_EXTRA_FEATURES } from '../../config';
import { requestForcedReflow, requestMeasure } from '../../lib/fasterdom/fasterdom';
import { getPerpsStoppedProceedsWithdrawal, getPerpsUncertainStep } from '../../global/helpers/perps';
import {
  ADDON_BANNER_KEY_PREFIX, OPERATION_BANNER_KEY_PREFIX, PERPS_BANNER_KEY_PREFIX, selectCurrentAccountId,
  selectCurrentAccountState, selectOperationBannerKeys,
  selectPerpsCurrency, selectPerpsMarketAssetsById,
} from '../../global/selectors';
import buildClassName from '../../util/buildClassName';
import { createChunkLoader } from '../../util/chunkLoading';
import { animateShift } from '../../util/layoutChangeAnimation';
import { getUiAddon } from '../../addons';

import useChunk from '../../hooks/useChunk';
import useEffectOnce from '../../hooks/useEffectOnce';
import useIsMotionDisabled from '../../hooks/useIsMotionDisabled';
import useLastCallback from '../../hooks/useLastCallback';
import useShowTransition from '../../hooks/useShowTransition';

import OperationBanner from './OperationBanner';

import styles from './OperationBanners.module.scss';

interface OwnProps extends OperationBannerScope {
  className?: string;
}

interface StateProps {
  accountId?: string;
  inProgressKey?: string;
  stoppedKey?: string;
  longOperations?: ApiOperation[];
  perpsOperations?: Record<string, ApiPerpsOperation>;
  perpsReceipts?: Record<string, PerpsOperationReceipt>;
  perpsAssets?: Record<string, ApiPerpsMarketAsset>;
  currency: PerpsCurrency;
  animationLevel: AnimationLevel;
  isSensitiveDataHidden?: true;
}

/** What a banner tells of its operation */
interface BannerContent {
  operation?: ApiPerpsOperation;
  quote?: ApiPerpsQuote;
  symbol?: string;
  uncertainStep?: PerpsUncertainStep;
  stoppedWithdrawal?: PerpsStoppedProceedsWithdrawal;
  longOperation?: ApiOperation;
}

// Matches the transition of `.banner` in `OperationBanners.module.scss`
const BANNER_TRANSITION_DURATION = 350;
const ROOM_SHIFT_DURATION = 350;
const ROOM_SHIFT_EASING = 'cubic-bezier(0.2, 0.1, 0.2, 1)';

const loadPerpsOperationBanner = createChunkLoader(
  () => import('../futures/OperationBanner').then((module) => module.default),
);
// Asked for only once a banner of the addon's operation shows, so the addon is there
const loadAddonOperationViews = createChunkLoader(() => getUiAddon()!.operations!.loadViews());
const loadCoreOperationViews = createChunkLoader(
  () => import('../swap/operationViews').then((module) => module.default),
);

function OperationBanners({
  className, accountId, inProgressKey, stoppedKey, longOperations, perpsOperations, perpsReceipts, perpsAssets,
  currency, animationLevel, isSensitiveDataHidden,
}: OwnProps & StateProps) {
  const { loadOperations } = getActions();

  const ref = useRef<HTMLDivElement>();
  const isMotionDisabled = useIsMotionDisabled(animationLevel);
  const isAnimationDisabled = animationLevel === ANIMATION_LEVEL_MIN;
  const PerpsOperationBanner = useChunk(
    loadPerpsOperationBanner, hasBannerOf(PERPS_BANNER_KEY_PREFIX, inProgressKey, stoppedKey),
  );
  const addonViews = useChunk(
    loadAddonOperationViews, hasBannerOf(ADDON_BANNER_KEY_PREFIX, inProgressKey, stoppedKey),
  );
  const coreViews = useChunk(
    loadCoreOperationViews, hasBannerOf(OPERATION_BANNER_KEY_PREFIX, inProgressKey, stoppedKey),
  );

  // The SDK tells only of operations that change, so those from before a restart show, and go on, once the list is read
  useEffect(() => {
    if (accountId && !NO_EXTRA_FEATURES) loadOperations({ accountId });
  }, [accountId, loadOperations]);

  const shownKeys = useMemo(() => [inProgressKey, stoppedKey].filter((key): key is string => (
    key !== undefined && Boolean(key.startsWith(PERPS_BANNER_KEY_PREFIX)
      ? PerpsOperationBanner
      : key.startsWith(OPERATION_BANNER_KEY_PREFIX) ? coreViews : addonViews)
  )), [inProgressKey, stoppedKey, PerpsOperationBanner, addonViews, coreViews]);

  // Built once per change of the operations, as a new object on each render would render the memoized banners again
  const stoppedWithdrawals = useMemo(() => Object.fromEntries(Object.values(perpsOperations ?? {}).map((operation) => (
    [operation.id, getPerpsStoppedProceedsWithdrawal(operation, longOperations)]
  ))), [perpsOperations, longOperations]);

  const [renderedKeys, setRenderedKeys] = useState(shownKeys);
  // The keys as last changed, ahead of the render, so banners that close in the same frame all leave
  const latestKeysRef = useRef(renderedKeys);
  const prevTopsRef = useRef<Map<HTMLElement, number>>();
  // A banner leaves as its operation moves on, as to the toast of its result, so it keeps what it told while it shows
  const shownContentsRef = useRef<Record<string, BannerContent>>({});

  // Call only in the measure phase, since it reads where the content is before the change
  const changeRenderedKeys = useLastCallback((keys: string[]) => {
    if (keys.join() === latestKeysRef.current.join()) return;

    prevTopsRef.current = !isMotionDisabled && ref.current ? measureTops(ref.current) : undefined;
    latestKeysRef.current = keys;
    setRenderedKeys(keys);
  });

  useEffect(() => {
    changeRenderedKeys(isAnimationDisabled ? shownKeys : mergeKeys(renderedKeys, shownKeys));
  }, [shownKeys, isAnimationDisabled, renderedKeys, changeRenderedKeys]);

  const handleBannerClosed = useLastCallback((bannerKey: string) => {
    delete shownContentsRef.current[bannerKey];
    requestMeasure(() => {
      changeRenderedKeys(latestKeysRef.current.filter((key) => key !== bannerKey));
    });
  });

  useLayoutEffect(() => {
    const prevTops = prevTopsRef.current;
    if (!prevTops) return;

    prevTopsRef.current = undefined;
    requestForcedReflow(() => {
      if (!ref.current) return undefined;

      const shifts = Array.from(measureTops(ref.current), ([element, top]) => {
        const prevTop = prevTops.get(element);
        return [element, prevTop === undefined ? 0 : prevTop - top] as const;
      }).filter(([, shift]) => shift !== 0);

      return () => {
        shifts.forEach(([element, shift]) => {
          animateShift(element, 0, shift, ROOM_SHIFT_DURATION, ROOM_SHIFT_EASING);
        });
      };
    });
  }, [renderedKeys]);

  function renderBanner(bannerKey: string) {
    const isPerps = bannerKey.startsWith(PERPS_BANNER_KEY_PREFIX);
    const isCore = bannerKey.startsWith(OPERATION_BANNER_KEY_PREFIX);
    const operationId = bannerKey.slice((
      isPerps ? PERPS_BANNER_KEY_PREFIX : isCore ? OPERATION_BANNER_KEY_PREFIX : ADDON_BANNER_KEY_PREFIX
    ).length);
    const views = isCore ? coreViews : addonViews;
    const isOpen = shownKeys.includes(bannerKey);
    const content = (!isOpen && shownContentsRef.current[bannerKey]) || buildContent(isPerps, operationId);
    if (isOpen) shownContentsRef.current[bannerKey] = content;

    return (
      <BannerTransition
        key={bannerKey}
        bannerKey={bannerKey}
        isOpen={isOpen}
        onClosed={handleBannerClosed}
      >
        {isPerps ? PerpsOperationBanner && (
          <PerpsOperationBanner
            operation={content.operation}
            quote={content.quote}
            symbol={content.symbol}
            uncertainStep={content.uncertainStep}
            stoppedWithdrawal={content.stoppedWithdrawal}
            currency={currency}
            isSensitiveDataHidden={isSensitiveDataHidden}
            isMotionDisabled={isMotionDisabled}
          />
        ) : views && (
          <OperationBanner
            operation={content.longOperation}
            views={views}
            isMotionDisabled={isMotionDisabled}
            isSensitiveDataHidden={isSensitiveDataHidden}
          />
        )}
      </BannerTransition>
    );
  }

  function buildContent(isPerps: boolean, operationId: string): BannerContent {
    if (!isPerps) return { longOperation: longOperations?.find(({ id }) => id === operationId) };

    const operation = perpsOperations?.[operationId];
    return {
      operation,
      quote: perpsReceipts?.[operationId]?.quote,
      symbol: operation && perpsAssets?.[operation.assetId]?.symbol,
      uncertainStep: operation && getPerpsUncertainStep(operation, longOperations),
      stoppedWithdrawal: stoppedWithdrawals[operationId],
    };
  }

  return (
    <div ref={ref} className={buildClassName(styles.root, !renderedKeys.length && styles.rootEmpty, className)}>
      {renderedKeys.map(renderBanner)}
    </div>
  );
}

function BannerTransition({
  bannerKey, isOpen, onClosed, children,
}: {
  bannerKey: string;
  isOpen: boolean;
  onClosed: (bannerKey: string) => void;
  children: TeactNode;
}) {
  // A toast can take the operation over before its banner first shows, and that banner leaves without taking room
  const hasShownRef = useRef(isOpen);
  if (isOpen) hasShownRef.current = true;
  const hasShown = hasShownRef.current;

  const handleCloseAnimationEnd = useLastCallback(() => onClosed(bannerKey));
  const { ref } = useShowTransition({
    isOpen,
    className: false,
    closeDuration: BANNER_TRANSITION_DURATION,
    onCloseAnimationEnd: handleCloseAnimationEnd,
  });

  useEffectOnce(() => {
    if (!hasShown) onClosed(bannerKey);
  });

  if (!hasShown) return undefined;

  return <div ref={ref} role="status" className={styles.banner}>{children}</div>;
}

export default memo(withGlobal<OwnProps>((global, scope): StateProps => {
  const keys = selectOperationBannerKeys(global, scope);
  const accountState = selectCurrentAccountState(global);

  return {
    accountId: selectCurrentAccountId(global),
    inProgressKey: keys?.inProgress,
    stoppedKey: keys?.stopped,
    longOperations: accountState?.operations,
    perpsOperations: accountState?.perpsOperations,
    perpsReceipts: accountState?.perpsReceipts,
    perpsAssets: selectPerpsMarketAssetsById(global),
    currency: selectPerpsCurrency(global),
    animationLevel: global.settings.animationLevel,
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
  };
})(OperationBanners));

function hasBannerOf(prefix: string, ...keys: (string | undefined)[]) {
  return keys.some((key) => key?.startsWith(prefix));
}

function mergeKeys(renderedKeys: string[], shownKeys: string[]) {
  const keys = shownKeys.slice();
  renderedKeys.forEach((key, index) => {
    if (!shownKeys.includes(key)) keys.splice(Math.min(index, keys.length), 0, key);
  });

  return keys;
}

function measureTops(root: HTMLElement) {
  const elements = Array.from(root.children) as HTMLElement[];
  for (let element = root.nextElementSibling; element; element = element.nextElementSibling) {
    elements.push(element as HTMLElement);
  }

  return new Map(elements.map((element) => [element, element.getBoundingClientRect().top]));
}
