import type { ElementRef } from '../../lib/teact/teact';
import React, {
  memo, useEffect, useRef, useState,
} from '../../lib/teact/teact';

import type { GlassArtwork } from './glass/artwork';
import type { ArtworkTurn } from './helpers/artworkTurn';
import type { RecapPage } from './helpers/pages';
import type { RecapStudio } from './helpers/studio';

import { requestMutation } from '../../lib/fasterdom/fasterdom';
import { animate } from '../../util/animation';
import buildClassName from '../../util/buildClassName';
import { logDebugError } from '../../util/logs';
import { GlassBoard, GlassMoment } from './glass/artwork';
import { STILL_TIME } from './constants';

import useForceUpdate from '../../hooks/useForceUpdate';
import useLastCallback from '../../hooks/useLastCallback';

import styles from './YearRecapStories.module.scss';

interface OwnProps {
  studio: RecapStudio;
  pages: RecapPage[];
  index: number;
  /** Grows with every shown page, which starts anew */
  pageKey: number;
  isPaused: boolean;
  isMotionDisabled: boolean;
  /** How far the user has turned the artwork */
  turn: ArtworkTurn;
  /** The page takes the place of the shown one at once */
  noFade: boolean;
  /** The window of the stories, which fades their content as it opens and closes */
  cardRef: ElementRef<HTMLDivElement>;
  /** Names the page for a screen reader */
  labelId: string;
  /** Sets the font of the texts */
  style: string;
}

interface PageArtwork {
  artwork: GlassArtwork;
  fit: RecapPage['fit'];
}

interface Playback {
  /** What is on the canvas, and its moment and its opacity there */
  drawn?: PageArtwork;
  drawnMoment: GlassMoment;
  drawnAlpha: number;
  /** The artwork of the current page, which has not been drawn yet */
  next?: PageArtwork;
  /** The canvas still shows the previous page, as the artwork of the current one is being made */
  isWaiting: boolean;
  /** The seconds that the current page has played, and when they were last counted */
  time: number;
  tickedAt: number;
  /** The window, and the room for the artwork in it */
  size: { width: number; height: number };
  area?: { x: number; y: number; width: number; height: number };
  /** The canvas has to be drawn even at the same moment */
  isDirty: boolean;
  /** Milliseconds between the latest frames, for the pixel ratio to go down when they come slowly */
  frameDurations: number[];
  pixelRatioIndex: number;
}

/** As long as the pages' own fade in the other stories */
const FADE_DURATION = 125;
/**
 * The next page's artwork is made in the middle of the current page, where its entrance is over, to be there in time
 */
const PREPARE_TIME = 3;
/** A display that refreshes more often than this gets every other frame */
const LEAST_FRAME_DURATION = 10;
/** The sharpest first. Beyond it, more pixels are not seen but take as long to draw. */
const PIXEL_RATIOS = [2, 1.5, 1];
/** Longer than a frame of a browser that draws 30 of them a second to save the battery, however fast the device is */
const SLOW_FRAME_DURATION = 40;
const MEASURED_FRAME_COUNT = 30;
/** More results than that stand in lines of a table */
const LARGE_RESULT_LIMIT = 2;
const CONTENT_OPACITY_PROPERTY = '--story-content-opacity';
const START = new GlassMoment(0);

/**
 * The artwork of the current page, drawn over the whole window with its middle above the room of the pages' captions
 */
function RecapScene({
  studio, pages, index, pageKey, isPaused, isMotionDisabled, turn, noFade, cardRef, labelId, style,
}: OwnProps) {
  const rootRef = useRef<HTMLDivElement>();
  const canvasHostRef = useRef<HTMLDivElement>();
  const lastFrameRef = useRef<HTMLCanvasElement>();
  const areaRef = useRef<HTMLDivElement>();
  const playbackRef = useRef<Playback>({
    drawnMoment: START,
    drawnAlpha: 1,
    isWaiting: true,
    time: 0,
    tickedAt: 0,
    size: { width: 0, height: 0 },
    isDirty: false,
    frameDurations: [],
    pixelRatioIndex: 0,
  });
  const [failedPageId, setFailedPageId] = useState<RecapPage['id']>();
  const updateAfterContextChange = useForceUpdate();

  const page = pages[index];
  const nextPage = pages[index + 1] as RecapPage | undefined;
  const isStill = isMotionDisabled || studio.isSlow;
  const isSummary = page.results.length > LARGE_RESULT_LIMIT;
  // Without a picture, the page has its results written on the background
  const isPlain = !studio.canDraw || failedPageId === page.id;

  const invalidate = useLastCallback(() => {
    playbackRef.current.isDirty = true;
  });

  useEffect(() => {
    let isLeft = false;
    const playback = playbackRef.current;
    playback.isWaiting = true;
    playback.time = 0;
    playback.next = undefined;
    playback.frameDurations = [];

    studio.getArtwork(page.createArtwork).then((artwork) => {
      if (isLeft) return;

      playback.next = { artwork, fit: page.fit };
      void studio.getLoadedArtwork(page.createArtwork).then(invalidate);
    }).catch((err: unknown) => {
      logDebugError('RecapScene', err);
      if (!isLeft) setFailedPageId(page.id);
    });

    return () => {
      isLeft = true;
    };
  }, [invalidate, page, pageKey, studio]);

  const prepareNextPage = useLastCallback(() => {
    if (!nextPage) return;

    // A failure shows once the page itself does
    studio.getLoadedArtwork(nextPage.createArtwork).catch((err: unknown) => logDebugError('RecapScene', err));
  });

  function draw({ artwork, fit }: PageArtwork, moment: GlassMoment, alpha?: number) {
    const { area, size } = playbackRef.current;
    const board = new GlassBoard({
      area: area!, size, hasCopy: true, fit,
    });
    studio.draw(artwork, moment, board, alpha);
  }

  // The previous page fades out over the current one, as the canvas shows only one of them at a time
  const fadeLastFrame = useLastCallback(() => {
    const { drawn, drawnMoment } = playbackRef.current;
    const lastFrame = lastFrameRef.current!;
    lastFrame.width = studio.canvas.width;
    lastFrame.height = studio.canvas.height;
    // The canvas keeps its pixels only until the browser shows them
    draw(drawn!, drawnMoment);
    lastFrame.getContext('2d')!.drawImage(studio.canvas, 0, 0);
    lastFrame.animate([{ opacity: 1 }, { opacity: 0 }], FADE_DURATION);
  });

  const lowerSlowPixelRatio = useLastCallback((frameDuration: number) => {
    const playback = playbackRef.current;
    playback.frameDurations.push(frameDuration);
    if (playback.frameDurations.length < MEASURED_FRAME_COUNT) return;

    // Making an artwork takes a single long frame, which the middle one is not
    const middleDuration = playback.frameDurations.sort((a, b) => a - b)[MEASURED_FRAME_COUNT / 2];
    playback.frameDurations = [];
    if (middleDuration > SLOW_FRAME_DURATION && playback.pixelRatioIndex < PIXEL_RATIOS.length - 1) {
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
    if (frameDuration < LEAST_FRAME_DURATION || !playback.area || !studio.canDraw) return;

    playback.tickedAt = now;
    turn.advance(frameDuration / 1000);
    if (playback.next) {
      if (playback.drawn && !noFade && !isMotionDisabled) fadeLastFrame();
      playback.drawn = playback.next;
      playback.next = undefined;
      playback.isWaiting = false;
      playback.isDirty = true;
      turn.reset();
    } else if (!isPaused && !playback.isWaiting) {
      playback.time += frameDuration / 1000;
      if (!isStill) lowerSlowPixelRatio(frameDuration);
    }
    if (!playback.drawn) return;

    resizeCanvas();
    const { drawnMoment } = playback;
    const time = playback.isWaiting ? drawnMoment.time : isStill ? STILL_TIME : playback.time;
    const moment = new GlassMoment(time, isStill ? undefined : turn.value);
    const isSame = time === drawnMoment.time && moment.turn.every((angle, axis) => angle === drawnMoment.turn[axis]);
    const alpha = Number(cardRef.current?.style.getPropertyValue(CONTENT_OPACITY_PROPERTY) || 1);
    if (!playback.isDirty && isSame && alpha === playback.drawnAlpha) return;

    draw(playback.drawn, moment, alpha);
    playback.drawnMoment = moment;
    playback.drawnAlpha = alpha;
    playback.isDirty = false;
    // An empty canvas is black
    if (!studio.canvas.isConnected) {
      studio.canvas.className = styles.canvas;
      canvasHostRef.current!.append(studio.canvas);
    }
  });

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
    };
  }, [studio, tick]);

  useEffect(() => {
    if (isPaused) return undefined;

    const timeout = setTimeout(prepareNextPage, PREPARE_TIME * 1000);
    return () => clearTimeout(timeout);
  }, [isPaused, pageKey, prepareNextPage]);

  useEffect(() => {
    studio.onContextChange = () => {
      invalidate();
      updateAfterContextChange();
    };

    return () => {
      studio.onContextChange = undefined;
    };
  }, [invalidate, studio, updateAfterContextChange]);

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
      <canvas ref={lastFrameRef} className={styles.lastFrame} />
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
