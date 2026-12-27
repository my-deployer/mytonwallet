import type { ElementRef } from '../../../lib/teact/teact';
import React, { memo, useEffect, useMemo, useRef, useState } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { StorySourceMorph } from '../../common/stories/storyMorph';
import type { StoryPageId } from './helpers/storyPages';
import type { StoryControls } from './scenes/StoryParts';
import type { StageLayout, StoryHandoff } from './StoryScene';

import { APP_NAME } from '../../../config';
import buildClassName from '../../../util/buildClassName';
import useStoryPlayer from '../../common/stories/useStoryPlayer';
import { STORY_DURATION_S } from './helpers/storyMotion';

import useCurrentOrPrev from '../../../hooks/useCurrentOrPrev';
import useFlag from '../../../hooks/useFlag';
import useIsMotionDisabled from '../../../hooks/useIsMotionDisabled';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import useUniqueId from '../../../hooks/useUniqueId';

import StoryFrame from '../../common/stories/StoryFrame';
import Transition from '../../ui/Transition';
import { DEFAULT_LEVERAGE } from './scenes/LeverageScene';
import { formatUsd } from './scenes/StoryParts';
import StoryScene from './StoryScene';

import styles from './Stories.module.scss';

interface OwnProps {
  isOpen: boolean;
  /** The button that opens the stories, which they grow out of and go back into */
  sourceRef?: ElementRef<HTMLElement>;
  /** The source is drawn of parts, which turn into the first page's own, so that page comes in with them */
  sourceMorph?: StorySourceMorph;
  onClose: NoneToVoidFunction;
}

interface StateProps {
  animationLevel: number;
}

const PAGES: { id: StoryPageId; titleKey: string; bodyKey: string }[] = [
  { id: 'intro', titleKey: 'PerpsStoryIntroTitle', bodyKey: 'PerpsStoryIntroBody' },
  { id: 'long', titleKey: 'PerpsStoryLongTitle', bodyKey: 'PerpsStoryLongBody' },
  { id: 'short', titleKey: 'PerpsStoryShortTitle', bodyKey: 'PerpsStoryShortBody' },
  { id: 'leverage', titleKey: 'PerpsStoryLeverageTitle', bodyKey: 'PerpsStoryLeverageBody' },
  { id: 'liquidation', titleKey: 'PerpsStoryLiquidationTitle', bodyKey: 'PerpsStoryLiquidationBody' },
  { id: 'funding', titleKey: 'PerpsStoryFundingTitle', bodyKey: 'PerpsStoryFundingBody' },
  { id: 'finale', titleKey: 'PerpsStoryFinaleTitle', bodyKey: 'PerpsStoryFinaleBody' },
];
const PAGE_DURATIONS = PAGES.map(() => STORY_DURATION_S);
const FINALE_INDEX = PAGES.length - 1;
// The pages whose scenes take the room their tallest copy leaves, so their card groups stand in one place
const SCENE_PAGES = PAGES.slice(0, FINALE_INDEX);
const LEVERAGE_INDEX = PAGES.findIndex(({ id }) => id === 'leverage');
const MARGIN_USD = 10;
// The leverage text takes the room of a two-digit leverage in each plural form, so the scene stays put as it changes
const ROOM_LEVERAGES = [31, 34, 40];

function Stories({
  isOpen, sourceRef, sourceMorph, animationLevel, onClose,
}: OwnProps & StateProps) {
  const { openFuturesMarket } = getActions();
  const lang = useLang();
  const titleIdPrefix = useUniqueId('perps-story-title-');

  // The user has set a control of the page, which stays set until the user leaves it
  const [isControlTaken, takeControl, untakeControl] = useFlag();
  // The user holds a control of the page, which pauses it meanwhile
  const [isControlHeld, holdControl, releaseControl] = useFlag();
  const [leverage, setLeverage] = useState(DEFAULT_LEVERAGE);
  // The market of a tapped tile, which opens once the stories have closed
  const selectedAssetIdRef = useRef<string>();
  // Set when the previous page ran out, so this page starts from its last frame
  const [handoff, setHandoff] = useState<StoryHandoff>();
  const lastLayoutRef = useRef<StageLayout>();
  const isMotionDisabled = useIsMotionDisabled(animationLevel);

  const handlePageChange = useLastCallback((isAutoAdvance: boolean) => {
    const fromLayout = lastLayoutRef.current;
    setHandoff(isAutoAdvance && fromLayout && !isMotionDisabled
      ? { fromPageId: page.id, fromLayout, fromLeverage: isControlTaken ? leverage : undefined }
      : undefined);
    untakeControl();
    releaseControl();
    setLeverage(DEFAULT_LEVERAGE);
  });

  // Starting over calls off the market a tapped tile was to open once the stories closed
  const handleStartOver = useLastCallback(() => {
    selectedAssetIdRef.current = undefined;
    setHandoff(undefined);
  });

  const player = useStoryPlayer({
    isOpen,
    isMotionDisabled,
    pageCount: PAGES.length,
    pageDurations: PAGE_DURATIONS,
    isPaused: isControlHeld,
    copyState: leverage,
    sourceRef,
    sourceMorph,
    onPageChange: handlePageChange,
    onStartOver: handleStartOver,
    onClose,
  });
  const {
    shouldRender, index, pageKey, isPaused, hasLeftOpeningPage, hasStartedOver,
  } = player;
  const page = PAGES[index];
  // The page that fades out keeps its title, so every shown page gets its own id
  const pageTitleId = `${titleIdPrefix}${pageKey}`;

  // The background pattern flows from the moment the stories open, through every page and the closing
  const openTime = useMemo(() => (isOpen ? Number(document.timeline.currentTime) : undefined), [isOpen]);
  const patternStartTime = useCurrentOrPrev(openTime, true);

  const handleMarketSelect = useLastCallback((assetId: string) => {
    selectedAssetIdRef.current = assetId;
    onClose();
  });

  const controls: StoryControls = useMemo(() => ({
    leverage,
    isTaken: isControlTaken,
    isOpen,
    onLeverageChange: setLeverage,
    onTake: takeControl,
    onHold: holdControl,
    onRelease: releaseControl,
    onMarketSelect: handleMarketSelect,
  }), [handleMarketSelect, holdControl, isControlTaken, isOpen, leverage, releaseControl, takeControl]);

  const handleLayout = useLastCallback((layout: StageLayout) => {
    lastLayoutRef.current = layout;
  });

  useEffect(() => {
    if (!isOpen) return;

    untakeControl();
    releaseControl();
    setLeverage(DEFAULT_LEVERAGE);
  }, [isOpen, releaseControl, untakeControl]);

  // A tapped market opens once the stories have gone back into their button
  useEffect(() => {
    if (shouldRender) return;

    setHandoff(undefined);
    const assetId = selectedAssetIdRef.current;
    selectedAssetIdRef.current = undefined;
    if (assetId) openFuturesMarket({ assetId });
  }, [openFuturesMarket, shouldRender]);

  // A page that takes over from the previous one shows at once. Its copy stands over the pages, so a page change only
  // fades the copy, and the page under it keeps the copy's room.
  function renderPage() {
    return (
      <div className={styles.page}>
        <StoryScene
          pageId={page.id}
          isPaused={isPaused}
          isMotionDisabled={isMotionDisabled}
          patternStartTime={patternStartTime}
          handoff={handoff}
          noEntrance={Boolean(sourceMorph) && !hasLeftOpeningPage}
          controls={controls}
          onLayout={handleLayout}
        />
        {renderContent(index, leverage, 'room')}
      </div>
    );
  }

  function renderCopy(pageIndex: number, bodyLeverage: number, isShown: boolean) {
    return renderContent(pageIndex, bodyLeverage, isShown ? 'shown' : 'leaving');
  }

  // The copy stands on the bottom edge of the room of the tallest copy. A page keeps the room of its copy unseen, and the
  // copy shows over it, or fades out there once the page has been left.
  function renderContent(pageIndex: number, bodyLeverage: number, kind: 'room' | 'leaving' | 'shown') {
    const { titleKey } = PAGES[pageIndex];
    const isFinale = pageIndex === FINALE_INDEX;
    const isShown = kind === 'shown';

    return (
      <div className={buildClassName(styles.content, kind === 'room' && styles.contentRoom)} aria-hidden={!isShown}>
        <div className={styles.copyRoom}>
          {!isFinale && SCENE_PAGES.map((scenePage, i) => (
            (i === LEVERAGE_INDEX ? ROOM_LEVERAGES : [undefined]).map((roomLeverage) => (
              <div className={buildClassName(styles.copy, styles.roomCopy)} aria-hidden>
                <div className={styles.title}>{lang(scenePage.titleKey)}</div>
                <p className={styles.body}>{renderBody(i, roomLeverage)}</p>
              </div>
            ))
          ))}
          {isShown ? (
            <div className={styles.copy}>
              <h2 id={pageTitleId} className={styles.title} data-story-part="title">{lang(titleKey)}</h2>
              <p className={styles.body} data-story-part="body">{renderBody(pageIndex, bodyLeverage)}</p>
            </div>
          ) : (
            <div className={styles.copy}>
              <div className={styles.title}>{lang(titleKey)}</div>
              <p className={styles.body}>{renderBody(pageIndex, bodyLeverage)}</p>
            </div>
          )}
        </div>
        {isFinale && (
          <button type="button" className={styles.button} tabIndex={isShown ? undefined : -1} onClick={onClose}>
            {lang('PerpsStoryViewMarkets')}
          </button>
        )}
      </div>
    );
  }

  // The leverage text follows the leverage the user sets
  function renderBody(pageIndex: number, bodyLeverage = DEFAULT_LEVERAGE) {
    const { bodyKey } = PAGES[pageIndex];
    if (pageIndex !== LEVERAGE_INDEX) return lang(bodyKey, { app_name: APP_NAME });

    return lang(bodyKey, {
      leverage: bodyLeverage,
      position: formatUsd(MARGIN_USD * bodyLeverage, true),
    }, undefined, bodyLeverage);
  }

  if (!shouldRender) return undefined;

  return (
    <StoryFrame player={player} labelId={pageTitleId} renderCopy={renderCopy}>
      <Transition
        activeKey={pageKey}
        name={handoff || hasStartedOver ? 'none' : 'semiFade'}
        className={styles.pages}
        shouldCleanup
      >
        {renderPage()}
      </Transition>
    </StoryFrame>
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => ({
  animationLevel: global.settings.animationLevel,
}))(Stories));
