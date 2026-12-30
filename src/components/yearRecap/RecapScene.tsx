import type { ElementRef } from '../../lib/teact/teact';
import React, {
  memo, useEffect, useRef, useState,
} from '../../lib/teact/teact';

import type { GlassArtwork } from './glass/artwork';
import type { RecapPage } from './helpers/pages';
import type { RecapStudio } from './helpers/studio';

import { requestMutation } from '../../lib/fasterdom/fasterdom';
import { animate } from '../../util/animation';
import buildClassName from '../../util/buildClassName';
import { logDebugError } from '../../util/logs';
import { pause } from '../../util/schedulers';
import { GlassBoard, GlassMoment } from './glass/artwork';
import { getTurn } from './glass/turntable';
import { STILL_TIME } from './constants';

import useFlag from '../../hooks/useFlag';
import useForceUpdate from '../../hooks/useForceUpdate';
import useLastCallback from '../../hooks/useLastCallback';

import styles from './YearRecapStories.module.scss';

interface OwnProps {
  studio: RecapStudio;
  pages: RecapPage[];
  index: number;
  /** Grows with every shown page, which starts anew */
  pageKey: number;
  /** The window stands in its place, neither opening nor closing */
  isShown: boolean;
  isPaused: boolean;
  isMotionDisabled: boolean;
  /** The page takes the place of the shown one at once */
  noFade: boolean;
  /** The window of the stories, which fades their content as it opens and closes */
  cardRef: ElementRef<HTMLDivElement>;
  /** Names the page for a screen reader */
  labelId: string;
  /** Sets the font of the texts */
  style: string;
  /** For a scene that gets ready unseen: whether nobody sees that a frame of the page comes late */
  getIsAtRest?: () => boolean;
  /** The device may have become able or unable to draw */
  onDeviceChange: NoneToVoidFunction;
}

interface PlayedPage {
  pageKey: number;
  artwork: GlassArtwork;
  fit: RecapPage['fit'];
  /** The seconds that it has played */
  time: number;
}

interface Playback {
  /** The page on the canvas: the current one or, until its artwork has been made, the previous one */
  shown?: PlayedPage;
  /** The page that has been left, and its fade over the canvas */
  leaving?: { page: PlayedPage; fade: Animation };
  /** The current page once its artwork has been made, to be shown in the next frame */
  next?: PlayedPage;
  /** The seconds of the sky, which is one for all pages */
  skyTime: number;
  /** When the seconds were last counted */
  tickedAt: number;
  /** The page that was drawn last, unless what it was drawn with is gone */
  drawnPageKey?: number;
  /** The opacity of the artwork on the canvas */
  drawnAlpha: number;
  /** The window, and the room for the artwork in it */
  size: { width: number; height: number };
  area?: { x: number; y: number; width: number; height: number };
  /** The canvas has to be drawn even while nothing moves */
  isDirty: boolean;
  /** Artworks are being made between the frames */
  isPreparing: boolean;
  /** Milliseconds between the latest frames, for the pixel ratio to go down when they come slowly */
  frameDurations: number[];
  pixelRatioIndex: number;
}

/** How long the next pages wait for a silent host of a token's logo, in milliseconds */
const LOAD_TIMEOUT = 3000;
/** In milliseconds. A page whose picture takes longer has its results written out until then. */
const LONGEST_BLANK = 500;
/** As long as the pages' own fade in the other stories */
const FADE_DURATION = 125;
/** The snow does not leap over the time in which the browser drew no frames, in seconds */
const LONGEST_SKY_STEP = 0.25;
/** A display that refreshes more often than this gets every other frame */
const LEAST_FRAME_DURATION = 10;
/** The sharpest first. Beyond it, more pixels are not seen but take as long to draw. */
const PIXEL_RATIOS = [2, 1.5, 1];
/** Longer than a frame of a browser that draws 30 of them a second to save the battery, however fast the device is */
const SLOW_FRAME_DURATION = 40;
/** A slice of the work on the artworks lasts as long as a frame, so the frames come up to twice slower meanwhile */
const SLOW_PREPARING_FRAME_DURATION = 2 * SLOW_FRAME_DURATION;
const MEASURED_FRAME_COUNT = 30;
/** More results than that stand in lines of a table */
const LARGE_RESULT_LIMIT = 2;
const CONTENT_OPACITY_PROPERTY = '--story-content-opacity';

/**
 * The artwork of the current page, drawn over the whole window with its middle above the room of the pages' captions
 */
function RecapScene({
  studio, pages, index, pageKey, isShown, isPaused, isMotionDisabled, noFade, cardRef, labelId, style,
  getIsAtRest, onDeviceChange,
}: OwnProps) {
  const rootRef = useRef<HTMLDivElement>();
  const canvasHostRef = useRef<HTMLDivElement>();
  const lastFrameRef = useRef<HTMLCanvasElement>();
  const areaRef = useRef<HTMLDivElement>();
  const playbackRef = useRef<Playback>({
    skyTime: 0,
    tickedAt: 0,
    drawnAlpha: 1,
    size: { width: 0, height: 0 },
    isDirty: false,
    isPreparing: false,
    frameDurations: [],
    pixelRatioIndex: 0,
  });
  const [failedPageId, setFailedPageId] = useState<RecapPage['id']>();
  const updateAfterContextChange = useForceUpdate();
  const [isLate, markLate, unmarkLate] = useFlag();

  const page = pages[index];
  const isStill = isMotionDisabled || studio.isSlow;
  const isSummary = page.results.length > LARGE_RESULT_LIMIT;
  // Without a picture, the page has its results written on the background
  const isPlain = !studio.canDraw || failedPageId === page.id || isLate;

  const invalidate = useLastCallback(() => {
    playbackRef.current.isDirty = true;
  });

  useEffect(() => {
    let isLeft = false;
    const playback = playbackRef.current;
    playback.next = undefined;
    playback.frameDurations = [];

    studio.getArtwork(page.createArtwork).then((artwork) => {
      if (isLeft) return;

      playback.next = {
        pageKey, artwork, fit: page.fit, time: 0,
      };
      void studio.getLoadedArtwork(page.createArtwork).then(invalidate);
    }).catch((err: unknown) => {
      logDebugError('RecapScene', err);
      if (!isLeft) setFailedPageId(page.id);
    });

    return () => {
      isLeft = true;
    };
  }, [invalidate, page, pageKey, studio]);

  useEffect(() => {
    if (!isShown || isLate) return undefined;

    const timeout = window.setTimeout(() => {
      if (playbackRef.current.drawnPageKey !== pageKey) markLate();
    }, LONGEST_BLANK);

    return () => window.clearTimeout(timeout);
  }, [isLate, isShown, markLate, pageKey]);

  // The artworks of the following pages are made one after another as soon as the window has come to its place, so that
  // a quick tap waits for none. The window itself would fly in jerks beside this work.
  useEffect(() => {
    let isLeft = false;
    const playback = playbackRef.current;
    playback.isPreparing = true;
    if (!isShown) return undefined;

    void (async () => {
      for (const { createArtwork } of pages.slice(index)) {
        if (isLeft) return;
        if (!studio.canDraw) break;

        try {
          await studio.getArtwork(createArtwork);
          // The studio of the closed stories would make the artwork anew
          if (isLeft) return;
          await Promise.race([studio.getLoadedArtwork(createArtwork), pause(LOAD_TIMEOUT)]);
        } catch (err: unknown) {
          // A failure shows once the page itself does
          logDebugError('RecapScene', err);
        }
      }
      if (isLeft) return;

      playback.isPreparing = false;
      playback.frameDurations = [];
    })();

    return () => {
      isLeft = true;
    };
  }, [index, isShown, pages, studio]);

  function draw({ artwork, fit, time }: PlayedPage, alpha: number) {
    const { area, size, skyTime } = playbackRef.current;
    const board = new GlassBoard({
      area: area!, size, hasCopy: true, fit,
    });
    const moment = isStill ? new GlassMoment(STILL_TIME, skyTime) : new GlassMoment(time, skyTime, getTurn(time));

    return studio.draw(artwork, moment, board, alpha);
  }

  // The canvas shows only one page at a time, so the leaving one fades out over it as a copy. It is drawn on to the end
  // under the same snow as the current page, so nothing but the artworks changes.
  function drawLeavingPage(page: PlayedPage, alpha: number) {
    const lastFrame = lastFrameRef.current!;
    const { canvas } = studio;
    if (lastFrame.width !== canvas.width || lastFrame.height !== canvas.height) {
      lastFrame.width = canvas.width;
      lastFrame.height = canvas.height;
    }
    draw(page, alpha);
    // The canvas keeps its pixels only until the browser shows them
    lastFrame.getContext('2d')?.drawImage(canvas, 0, 0);
  }

  const lowerSlowPixelRatio = useLastCallback((frameDuration: number) => {
    const playback = playbackRef.current;
    playback.frameDurations.push(frameDuration);
    if (playback.frameDurations.length < MEASURED_FRAME_COUNT) return;

    // The first frame of an artwork takes long, which the middle one is not
    const middleDuration = playback.frameDurations.sort((a, b) => a - b)[MEASURED_FRAME_COUNT / 2];
    playback.frameDurations = [];
    const slowDuration = playback.isPreparing ? SLOW_PREPARING_FRAME_DURATION : SLOW_FRAME_DURATION;
    if (middleDuration > slowDuration && playback.pixelRatioIndex < PIXEL_RATIOS.length - 1) {
      playback.pixelRatioIndex++;
    }
  });

  const resizeCanvas = useLastCallback(() => {
    const { size, pixelRatioIndex } = playbackRef.current;
    const ratio = Math.min(window.devicePixelRatio, PIXEL_RATIOS[pixelRatioIndex]);
    const [width, height] = [size.width, size.height].map((side) => Math.round(side * ratio));
    if (studio.canvas.width === width && studio.canvas.height === height) return;

    studio.canvas.width = width;
    studio.canvas.height = height;
    invalidate();
  });

  const tick = useLastCallback(() => {
    const playback = playbackRef.current;
    const now = performance.now();
    const frameDuration = now - playback.tickedAt;
    if (frameDuration < LEAST_FRAME_DURATION || !playback.area) return;

    // The page does not play while the device cannot draw it
    playback.tickedAt = now;
    if (getIsAtRest?.() === false || !studio.getIsReady()) return;

    const isMoving = !isPaused && !isStill;
    if (isMoving) {
      const step = frameDuration / 1000;
      if (step < LONGEST_SKY_STEP) playback.skyTime += step;
      if (playback.shown) playback.shown.time += step;
      if (playback.leaving) playback.leaving.page.time += step;
      lowerSlowPixelRatio(frameDuration);
    }
    if (playback.next) {
      playback.leaving = playback.shown && !noFade && !isMotionDisabled && !isPlain ? {
        page: playback.shown,
        fade: lastFrameRef.current!.animate([{ opacity: 1 }, { opacity: 0 }], FADE_DURATION),
      } : undefined;
      playback.shown = playback.next;
      playback.next = undefined;
      playback.isDirty = true;
    } else if (playback.leaving?.fade.playState === 'finished') {
      playback.leaving = undefined;
    }
    if (!playback.shown) return;

    // Numbers do not count up again to results that have been seen, written out or still
    if (isPlain || isStill) playback.shown.time = Math.max(playback.shown.time, STILL_TIME);
    resizeCanvas();
    const alpha = Number(cardRef.current?.style.getPropertyValue(CONTENT_OPACITY_PROPERTY) || 1);
    if (!isMoving && !playback.isDirty && alpha === playback.drawnAlpha) return;

    if (playback.leaving) drawLeavingPage(playback.leaving.page, alpha);
    if (!draw(playback.shown, alpha)) return;

    // The page can be marked as late just before this frame, too late for this render to know
    if (playback.drawnPageKey !== pageKey && playback.shown.pageKey === pageKey) unmarkLate();
    playback.drawnPageKey = playback.shown.pageKey;
    playback.drawnAlpha = alpha;
    playback.isDirty = false;
    // An empty canvas is black
    if (!studio.canvas.isConnected) {
      studio.canvas.className = styles.canvas;
      canvasHostRef.current!.append(studio.canvas);
    }
  });

  useEffect(invalidate, [invalidate, isPlain, isStill]);

  useEffect(() => {
    let isActive = true;
    playbackRef.current.tickedAt = performance.now();
    animate(() => {
      if (isActive) tick();
      return isActive;
    }, requestMutation);

    return () => {
      isActive = false;
      studio.canvas.remove();
      studio.releaseCanvas();
    };
  }, [studio, tick]);

  useEffect(() => {
    studio.onContextChange = () => {
      playbackRef.current.drawnPageKey = undefined;
      markLate();
      invalidate();
      updateAfterContextChange();
      onDeviceChange();
    };

    return () => {
      studio.onContextChange = undefined;
    };
  }, [invalidate, markLate, onDeviceChange, studio, updateAfterContextChange]);

  useEffect(() => {
    const [root, area] = [rootRef.current!, areaRef.current!];
    // The window's own transform as it opens does not change these sizes
    const observer = new ResizeObserver(() => {
      const size = { width: root.clientWidth, height: root.clientHeight };
      if (!size.width || !area.offsetHeight) return;

      playbackRef.current.size = size;
      playbackRef.current.area = {
        x: 0, y: area.offsetTop, width: size.width, height: area.offsetHeight,
      };
      invalidate();
    });
    observer.observe(root);
    observer.observe(area);

    return () => observer.disconnect();
  }, [invalidate]);

  return (
    <div ref={rootRef} className={styles.scene} style={style}>
      <div ref={canvasHostRef} className={buildClassName(styles.canvasHost, isPlain && styles.hidden)} />
      <canvas ref={lastFrameRef} className={buildClassName(styles.lastFrame, isPlain && styles.hidden)} />
      <div ref={areaRef} className={styles.area}>
        <div
          id={labelId}
          className={isPlain
            ? buildClassName(styles.results, isSummary && styles.summary)
            : 'visually-hidden'}
        >
          {page.heading && (
            <div className={buildClassName(styles.heading, isSummary && styles.summaryHeading)}>{page.heading}</div>
          )}
          {page.results.map(({ title, value }) => (
            <div key={title} className={buildClassName(isSummary && styles.summaryResult)}>
              <div className={buildClassName(styles.resultTitle, isSummary && styles.summaryText)}>{title}</div>
              {/* The space parts the two for a screen reader */}
              {' '}
              <div className={buildClassName(styles.resultValue, isSummary && styles.summaryText)}>{value}</div>
            </div>
          ))}
        </div>
      </div>
      <div className={styles.captionRoom} aria-hidden>
        {pages.map(({ id, caption }) => caption && (
          <div key={id} className={buildClassName(styles.caption, styles.roomCaption)}>{caption}</div>
        ))}
      </div>
    </div>
  );
}

export default memo(RecapScene);
