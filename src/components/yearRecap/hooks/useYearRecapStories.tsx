import type { ElementRef } from '../../../lib/teact/teact';
import React, { useEffect, useMemo, useRef, useState } from '../../../lib/teact/teact';
import { getActions, getGlobal } from '../../../global';

import type { AnimationLevel, YearRecapEntry } from '../../../global/types';
import type { StoryRehearsal } from '../../common/stories/useStoryWindow';
import type { RecapStudio } from '../helpers/studio';
import type { RestWatch } from '../helpers/watchRest';

import { selectCurrentAccountId, selectIsYearRecapBannerClosed, selectYearRecap } from '../../../global/selectors';
import { getIsRunningBuildServed } from '../../../util/appBuildInfo';
import { createChunkLoader, handleChunkLoadError, muteChunkLoadError } from '../../../util/chunkLoading';
import { logDebugError } from '../../../util/logs';
import { pause } from '../../../util/schedulers';
import { IS_INERT_SUPPORTED } from '../../../util/windowEnvironment';
import { watchRest } from '../helpers/watchRest';

import useFlag from '../../../hooks/useFlag';
import useIsMotionDisabled from '../../../hooks/useIsMotionDisabled';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import { getIsAnyModalOpen } from '../../ui/Modal';

import storyFrameStyles from '../../common/stories/StoryFrame.module.scss';
import shareModalStyles from '../ShareModal.module.scss';
import yearRecapStyles from '../YearRecapStories.module.scss';

// Vite never tries a failed stylesheet again, so the page has these from the start, not with the chunk that loads ahead.
// The bundler leaves out what nothing refers to.
const STYLES = [storyFrameStyles, shareModalStyles, yearRecapStyles];

const loadStories = createChunkLoader(async () => ({ ...await import('../chunk'), styles: STYLES }));

/** In ms. The stories have closed into their banner by then, with room to spare. */
const CLOSING_PERIOD = 1000;
/** In ms. The stories mostly open sooner, when a mark that comes and goes would only blink. */
const LONG_OPENING = 250;
/** In ms. Enough for the mark to show before the browser gets ready to draw the stories, when it shows nothing new. */
const MARK_PERIOD = 50;
/** In milliseconds. A page that takes longer to come to rest is likely in use, or the source is out of sight. */
const LONGEST_REST_WAIT = 1000;

/** Until then, an opening on the page always takes long */
let haveStoriesGotReady = false;
/** Where the stories can be opened from, which has them ready ahead */
interface Place {
  start: NoneToVoidFunction;
  drop: NoneToVoidFunction;
}

/** Each set of stories takes the memory of the device, so only the first of the places has one, the latest in use */
let places: Place[] = [];

type StoriesChunk = Awaited<ReturnType<typeof loadStories>>;

/** What the stories are drawn with */
interface StoriesKit {
  Stories: StoriesChunk['Stories'];
  fonts: Awaited<ReturnType<StoriesChunk['loadRecapFonts']>>;
  studio: RecapStudio;
}

/** The work done before the user opens the stories, while the page is at rest */
interface Preparation {
  rest: RestWatch;
  langCode?: string;
  isStill: boolean;
  /** Nothing can open the stories any more, or they have to get ready anew */
  isDropped?: boolean;
  /** The user has opened the stories and waits for them */
  isTaken?: boolean;
  studio?: RecapStudio;
  /** Resolves with nothing when the kit has failed to load, which is tried again after a tap */
  loading?: Promise<StoriesKit | undefined>;
}

interface StoriesSource extends StoriesKit {
  /** The year as it was when the stories opened, so that a newer answer does not change them on the way */
  entry: YearRecapEntry;
  accountId: string;
  langCode?: string;
  /** What the stories grew out of and close back into */
  sourceRef: ElementRef<HTMLDivElement>;
  /** The source before it showed that they are opening */
  sourceCopy?: HTMLElement;
  /** The user has not opened the stories yet */
  isAhead?: boolean;
}

/**
 * The stories of the year of the current account, `accountId`, which load as the user opens them from `ownSourceRef`,
 * or without one from their banner on Home or the capsule in place of the closed banner.
 */
export default function useYearRecapStories(
  accountId: string | undefined, animationLevel: AnimationLevel, ownSourceRef?: ElementRef<HTMLDivElement>,
) {
  const lang = useLang();
  const bannerRef = useRef<HTMLDivElement>();
  const capsuleRef = useRef<HTMLDivElement>();
  const isMotionDisabled = useIsMotionDisabled(animationLevel);
  const [stories, setStories] = useState<StoriesSource>();
  // A second tap can come before the page renders what the first one has changed
  const isLoadingRef = useRef(false);
  const storiesRef = useRef<StoriesSource>();
  const preparationRef = useRef<Preparation>();
  const [rehearsal, setRehearsal] = useState<StoryRehearsal>();
  const [isOpen, open, close] = useFlag();
  const [isLoading, markLoading, unmarkLoading] = useFlag();
  const [areShown, markShown, unmarkShown] = useFlag();
  // From the tap until the stories are on the screen, or do not get there
  const isOpening = isLoading || (Boolean(stories) && isOpen && !areShown);
  const [isOverdue, markOverdue, unmarkOverdue] = useFlag();
  const isLongOpening = isOpening && (isOverdue || !haveStoriesGotReady);

  useEffect(() => {
    if (!isOpening) return undefined;

    const timer = window.setTimeout(markOverdue, LONG_OPENING);

    return () => {
      window.clearTimeout(timer);
      unmarkOverdue();
    };
  }, [isOpening, markOverdue, unmarkOverdue]);

  // A dApp can ask for another wallet over the open stories
  useEffect(() => {
    if (stories && stories.accountId !== accountId) close();
  }, [accountId, close, stories]);

  // The stories leave the page once they have closed into their banner
  const leavingTimerRef = useRef<number>();
  useEffect(() => {
    if (!stories || isOpen || stories.isAhead) return undefined;

    leavingTimerRef.current = window.setTimeout(() => replaceStories(undefined), CLOSING_PERIOD);

    return () => window.clearTimeout(leavingTimerRef.current);
  }, [isOpen, stories]);

  // Destroying it holds up a frame, so it stays while the banner settles and goes with the closed stories
  const studio = stories?.studio;
  useEffect(() => () => studio?.destroy(), [studio]);

  function replaceStories(newStories?: StoriesSource) {
    storiesRef.current = newStories;
    setStories(newStories);
  }

  const startPreparation = useLastCallback(() => {
    if (!accountId || storiesRef.current || isLoadingRef.current || preparationRef.current) return;

    const preparation: Preparation = {
      rest: watchRest(() => getSourceRef(accountId).current), langCode: lang.code, isStill: isMotionDisabled,
    };
    preparationRef.current = preparation;
    void prepare(preparation, accountId);
  });

  const dropPreparation = useLastCallback(() => {
    const preparation = preparationRef.current;
    if (!preparation) return;

    preparationRef.current = undefined;
    preparation.isDropped = true;
    preparation.rest.stop();
    preparation.studio?.destroy();
    setRehearsal(undefined);
    removeStoriesAhead();
  });

  const place = useMemo<Place>(() => (
    { start: startPreparation, drop: dropPreparation }
  ), [dropPreparation, startPreparation]);

  /** Keeps the stories ready to open at once, for as long as they are not open. Returns what drops them. */
  const prepareStories = useLastCallback(() => {
    if (!places.includes(place)) places = [...places, place];
    startPreparation();

    return stopPreparing;
  });

  const stopPreparing = useLastCallback(() => {
    dropPreparation();
    const wasFirst = places[0] === place;
    places = places.filter((other) => other !== place);
    if (wasFirst) places[0]?.start();
  });

  useEffect(() => stopPreparing, [stopPreparing]);

  // The stories that have been open and left the page, or did not get to open, can be opened again
  useEffect(() => {
    if (!stories && !isLoading && places[0] === place) startPreparation();
  }, [isLoading, place, startPreparation, stories]);

  // Without motion, they get ready in another way, and in another language with another font
  useEffect(() => {
    const preparation = preparationRef.current;
    if (!preparation || (preparation.isStill === isMotionDisabled && preparation.langCode === lang.code)) return;

    dropPreparation();
    startPreparation();
  }, [dropPreparation, isMotionDisabled, lang.code, startPreparation]);

  function comeFirst() {
    if (places[0] === place) return;

    places[0]?.drop();
    places = [place, ...places.filter((other) => other !== place)];
  }

  async function prepare(preparation: Preparation, preparedAccountId: string) {
    const { rest } = preparation;
    const getIsDropped = () => preparationRef.current !== preparation;
    await rest.wait();
    if (getIsDropped()) return;

    comeFirst();
    const isServed = await getIsRunningBuildServed();
    if (getIsDropped()) return;

    if (isServed) {
      preparation.loading = loadKit(preparation).catch((err: unknown) => {
        muteChunkLoadError(err);
        logDebugError('useYearRecapStories', err);
        return undefined;
      });
    }
    const kit = await preparation.loading;
    const entry = selectYearRecap(getGlobal(), preparedAccountId);
    if (getIsDropped()) return;
    if (!kit || !entry) {
      dropPreparation();
      return;
    }

    const handleEnd = () => {
      rest.stop();
      if (getIsDropped()) return;

      haveStoriesGotReady = true;
      setRehearsal(undefined);
    };
    replaceStories({
      ...kit,
      entry,
      accountId: preparedAccountId,
      langCode: preparation.langCode,
      sourceRef: getSourceRef(preparedAccountId),
      isAhead: true,
    });
    // Without a flight, only the pages have to be ready. Old browsers would let the focus into the unseen window.
    if (kit.studio.canHoldUpPage && !preparation.isStill && IS_INERT_SUPPORTED) rehearse(rest, getIsDropped, handleEnd);
    else void kit.studio.warmUp(rest.wait).then(handleEnd);
  }

  /** Has the window go through its flight, and leave the page for as long as the page is not at rest */
  function rehearse(rest: RestWatch, getIsDropped: () => boolean, onEnd: NoneToVoidFunction) {
    const start = async () => {
      await rest.wait();
      if (!getIsDropped()) setRehearsal({ getIsAtRest: rest.getIsAtRest, waitForRest, onEnd });
    };

    // The window asks for every frame, seen or not
    const leave = () => {
      if (getIsDropped()) return;

      setRehearsal(undefined);
      void start();
    };

    const waitForRest = () => {
      if (rest.getIsAtRest()) return undefined;

      const timer = window.setTimeout(leave, LONGEST_REST_WAIT);

      return rest.wait().then(() => window.clearTimeout(timer));
    };

    void start();
  }

  function removeStoriesAhead() {
    if (storiesRef.current?.isAhead) replaceStories(undefined);
  }

  /** Hands over what has got ready, and leaves the rest of it to the opening */
  function takePreparation() {
    const preparation = preparationRef.current;
    if (!preparation) return undefined;

    if (preparation.langCode !== lang.code || storiesRef.current?.studio.canDraw === false) {
      dropPreparation();
      return undefined;
    }

    preparationRef.current = undefined;
    preparation.isTaken = true;
    preparation.rest.stop();
    void preparation.studio?.warmUp();
    setRehearsal(undefined);

    return preparation.loading;
  }

  function getSourceRef(sourceAccountId: string) {
    if (ownSourceRef) return ownSourceRef;

    return selectIsYearRecapBannerClosed(getGlobal(), sourceAccountId) ? capsuleRef : bannerRef;
  }

  const openStories = useLastCallback(async () => {
    if (!accountId || isLoadingRef.current) return;

    const wasBannerClosed = selectIsYearRecapBannerClosed(getGlobal(), accountId);
    const sourceRef = getSourceRef(accountId);
    // Only the banner and the capsule show that the stories are opening, which their picture in the window should not
    const sourceCopy = ownSourceRef ? undefined : sourceRef.current?.cloneNode(true) as HTMLElement | undefined;
    if (!isOpen) unmarkShown();
    // Stories that have not left the page yet open again with what they are drawn with, which new fonts would make anew
    const preparing = takePreparation();
    const current = storiesRef.current;
    const canKeep = current?.accountId === accountId && current.langCode === lang.code
      && (!current.isAhead || !isMotionDisabled);
    const kept = canKeep ? current : undefined;
    const loaded = kept ?? await load(preparing);

    // The user can go to another wallet, close the banner or open a dialog during the first download
    const global = getGlobal();
    const entry = selectYearRecap(global, accountId);
    const isOutdated = accountId !== selectCurrentAccountId(global)
      || (!ownSourceRef && selectIsYearRecapBannerClosed(global, accountId) !== wasBannerClosed);
    if (isOutdated || !entry || !sourceRef.current || getIsAnyModalOpen()) {
      if (!kept || kept.isAhead) loaded?.studio.destroy();
      removeStoriesAhead();
      return;
    }

    if (!loaded) {
      getActions().showError({ error: 'Failed to Load' });
      return;
    }

    // It could still run before the next render, and take the stories that open now off the page
    window.clearTimeout(leavingTimerRef.current);
    replaceStories({
      ...loaded, entry, accountId, langCode: lang.code, sourceRef, sourceCopy, isAhead: undefined,
    });
    open();
  });

  function load(preparing?: Promise<StoriesKit | undefined>) {
    isLoadingRef.current = true;
    markLoading();

    return Promise.resolve(preparing)
      .then(async (prepared) => {
        const kit = prepared ?? await loadKit();
        // The window that flies out of its source waits for the device itself
        if (isMotionDisabled) await kit.studio.warmUp();

        return kit;
      })
      .catch(handleChunkLoadError('useYearRecapStories'))
      .finally(() => {
        isLoadingRef.current = false;
        unmarkLoading();
      });
  }

  async function loadKit(): Promise<StoriesKit>;
  async function loadKit(preparation: Preparation): Promise<StoriesKit | undefined>;
  async function loadKit(preparation?: Preparation): Promise<StoriesKit | undefined> {
    const [{ Stories, loadRecapFonts, RecapStudio, openRecapWorkshop }] = await Promise.all([
      loadStories(), preparation || haveStoriesGotReady ? undefined : pause(MARK_PERIOD),
    ]);
    if (preparation?.isDropped) return undefined;

    openRecapWorkshop();
    const loadingFonts = loadRecapFonts(lang);
    // Whoever waits for the kit deals with the failure
    loadingFonts.catch(() => undefined);
    // The page can have moved meanwhile, and the device may take longer than a frame to make a studio
    await preparation?.rest.wait();
    if (preparation?.isDropped) return undefined;

    const studio = new RecapStudio(loadingFonts, Boolean(lang.isRtl));
    if (preparation) preparation.studio = studio;
    if (!preparation || preparation.isTaken) void studio.warmUp();
    try {
      return { Stories, fonts: await loadingFonts, studio };
    } catch (err: unknown) {
      studio.destroy();
      throw err;
    }
  }

  const handleShow = useLastCallback(() => {
    haveStoriesGotReady = true;
    markShown();
    if (places.includes(place)) comeFirst();
  });

  function renderStories() {
    if (!stories) return undefined;

    const {
      Stories, entry, fonts, studio, sourceRef, sourceCopy,
    } = stories;

    // Stays mounted while it finishes its closing transition. Another wallet's stories that open meanwhile are another
    // component, with a page and pictures to share of their own.
    return (
      <Stories
        key={stories.accountId}
        isOpen={isOpen}
        entry={entry}
        fonts={fonts}
        studio={studio}
        sourceRef={sourceRef}
        sourceCopy={sourceCopy}
        rehearsal={rehearsal}
        onShow={handleShow}
        onClose={close}
      />
    );
  }

  return {
    bannerRef, capsuleRef, isOpening, isLongOpening, isOpen, prepareStories, openStories, renderStories,
  };
}
