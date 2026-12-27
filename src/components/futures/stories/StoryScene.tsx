import React, {
  memo, useLayoutEffect, useMemo, useRef,
} from '../../../lib/teact/teact';

import type { PatternFlow, PatternIconName, StoryPalette } from './helpers/storyBackground';
import type { MotionStop, MotionTrack, StoryMotion } from './helpers/storyMotion';
import type { StoryPageId } from './helpers/storyPages';
import type { SceneHandoff, StageShift, StoryControls } from './scenes/StoryParts';

import { requestForcedReflow, requestMutation } from '../../../lib/fasterdom/fasterdom';
import buildClassName from '../../../util/buildClassName';
import buildStyle from '../../../util/buildStyle';
import {
  BACKGROUND_COLORS,
  buildMeshPolygons,
  buildPatternFlow,
  buildPatternIcons,
  MESH_COLORS,
  PATTERN_ICON_SIZE,
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
} from './helpers/storyBackground';
import {
  SHARED_EASE_IN_OUT, STORY_DURATION_S,
} from './helpers/storyMotion';
import { STORY_PAGES } from './helpers/storyPages';

import useLang from '../../../hooks/useLang';
import useStoryTimeline from './hooks/useStoryTimeline';

import { renderPatternIcon } from './PatternIcon';
import { HANDOFF_DURATION } from './scenes/StoryParts';

import styles from './StoryScene.module.scss';

/** Where the stage stands in the scene's space, and its scale */
export interface StageLayout {
  x: number;
  y: number;
  scale: number;
}

/** The page that ran out, which this page takes over from */
export interface StoryHandoff {
  fromPageId: StoryPageId;
  fromLayout: StageLayout;
  /** The leverage the user set on the page that ran out, which it stands at as the next page takes over */
  fromLeverage?: number;
}

interface OwnProps {
  pageId: StoryPageId;
  isPaused: boolean;
  isMotionDisabled: boolean;
  /** When the stories opened on the document's timeline, which the background pattern flows from */
  patternStartTime?: number;
  handoff?: StoryHandoff;
  /** The page comes in with the parts of the source the stories open from, rather than on its own */
  noEntrance?: boolean;
  controls: StoryControls;
  onLayout: (layout: StageLayout) => void;
}

const MESH_POLYGONS = buildMeshPolygons();

// The pattern lies above the previous page's background, so it shows only as much as that background fades out
const PATTERN_IN_STOPS: MotionStop[] = [[0, { opacity: 0 }, SHARED_EASE_IN_OUT], [HANDOFF_DURATION, { opacity: 1 }]];

/** A page's picture: its colored background with the icon pattern, and the scene drawn above the copy */
function StoryScene({
  pageId, isPaused, isMotionDisabled, patternStartTime, handoff, noEntrance, controls, onLayout,
}: OwnProps) {
  const lang = useLang();
  const areaRef = useRef<HTMLDivElement>();
  const layoutRef = useRef<StageLayout>();
  const { motion, start, getTime } = useStoryTimeline(isPaused, isMotionDisabled);
  const page = STORY_PAGES[pageId];
  const {
    Scene, groupHeight, patternIcons, backgroundStops, handoff: handoffKind,
  } = page;
  const from = handoff && handoffKind && !isMotionDisabled ? STORY_PAGES[handoff.fromPageId] : undefined;

  // Known once this page is laid out, when its animations start
  const getStageShift = (): StageShift => {
    const own = layoutRef.current!;
    const { fromLayout } = handoff!;

    return {
      x: (fromLayout.x - own.x) / own.scale,
      y: (fromLayout.y - own.y) / own.scale,
      scale: fromLayout.scale / own.scale,
    };
  };
  const sceneHandoff: SceneHandoff | undefined = from && { fromCard: from.card, getStageShift };
  // The scene goes on from the previous one, whose group stood centred where this scene's first frame is centred
  const continueShiftTrack: MotionTrack = () => {
    const shift = getStageShift();
    return buildShiftStops({ ...shift, y: shift.y + (shift.scale * (from!.groupHeight - groupHeight)) / 2 });
  };
  const fadeOutStops = from && buildBackgroundFadeStops(from.lastBackgroundFilter);

  // The scene keeps the proportions of the 402 px screen it is drawn for, shrinks when the copy leaves too little room
  // above it, and stands on whole pixels, so its hairlines stay sharp
  useLayoutEffect(() => {
    const area = areaRef.current!;
    const measureLayout = (width: number, height: number) => {
      const scale = Math.min(width / SCREEN_WIDTH, height / groupHeight);
      const layout = {
        x: snapToPixel((width - SCREEN_WIDTH * scale) / 2),
        y: snapToPixel((height - groupHeight * scale) / 2),
        scale,
      };
      layoutRef.current = layout;

      return () => {
        area.style.setProperty('--story-scale', String(scale));
        area.style.setProperty('--story-x', `${layout.x}px`);
        area.style.setProperty('--story-y', `${layout.y}px`);
        onLayout(layout);
      };
    };

    // The animations start in the frame that first shows the scene, once its layout is known
    requestForcedReflow(() => {
      const applyLayout = measureLayout(area.offsetWidth, area.offsetHeight);
      const startAnimations = start();

      return () => {
        applyLayout();
        startAnimations();
      };
    });

    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      // A page that leaves the screen has no size, and keeps its layout while it fades out
      if (!width || !height) return;

      requestMutation(measureLayout(width, height));
    });
    observer.observe(area);

    return () => observer.disconnect();
  }, [groupHeight, onLayout, start]);

  return (
    <>
      {renderMesh(page.palette, backgroundStops && motion(backgroundStops))}
      {from && renderMesh(from.palette, motion(fadeOutStops!), true)}
      <div ref={areaRef} className={styles.area}>
        <div ref={backgroundStops && motion(backgroundStops)} className={styles.patternClip} aria-hidden>
          <div ref={from && motion(PATTERN_IN_STOPS)} className={styles.patternArea} data-story-follows-card>
            <div
              className={styles.stage}
              style={buildStyle(`height: ${groupHeight}px`, `opacity: ${page.patternOpacity}`)}
            >
              {renderPattern(groupHeight, patternIcons)}
            </div>
          </div>
        </div>
        {from && (
          <div ref={motion(fadeOutStops!)} className={styles.patternClip} aria-hidden>
            <div className={styles.patternArea}>
              <div
                className={styles.stage}
                style={buildStyle(
                  `height: ${from.groupHeight}px`,
                  `opacity: ${from.patternOpacity}`,
                  buildLayoutTransform(handoff!.fromLayout),
                )}
              >
                {renderPattern(from.groupHeight, from.patternIcons)}
              </div>
            </div>
          </div>
        )}
        <div className={buildClassName(styles.stage, styles.sceneStage)} style={`height: ${groupHeight}px`}>
          <div
            ref={from && handoffKind === 'continue' ? motion(continueShiftTrack) : undefined}
            className={styles.stageContent}
          >
            {/* The copy tells what a picture shows, so a screen reader gets only the controls of a page */}
            <div className={styles.stageContent} aria-hidden={page.hasControls ? undefined : true}>
              <Scene
                motion={motion}
                isRtl={lang.isRtl}
                handoff={sceneHandoff}
                noEntrance={noEntrance}
                controls={controls}
                getTime={getTime}
              />
            </div>
          </div>
        </div>
        {from && handoffKind === 'frozen' && (
          <FrozenScene
            pageId={handoff!.fromPageId}
            layout={handoff!.fromLayout}
            leverage={handoff!.fromLeverage}
            exitMotion={motion}
            isRtl={lang.isRtl}
          />
        )}
      </div>
    </>
  );

  function renderMesh(palette: StoryPalette, elementRef?: (element?: Element) => void, isContinued?: boolean) {
    return (
      <div
        ref={elementRef}
        className={styles.background}
        style={`background-color: ${BACKGROUND_COLORS[palette]}`}
        aria-hidden
      >
        <svg
          className={buildClassName(styles.mesh, !isMotionDisabled && styles.drifting, isPaused && styles.paused)}
          // The previous page's background drifts on from where it was when that page ran out
          style={isContinued ? `animation-delay: ${-STORY_DURATION_S}s` : undefined}
          viewBox={`0 0 ${SCREEN_WIDTH} ${SCREEN_HEIGHT}`}
          preserveAspectRatio="none"
        >
          {MESH_POLYGONS.map(({ color, points }) => (
            <polygon points={points} fill={MESH_COLORS[palette][color]} />
          ))}
        </svg>
      </div>
    );
  }

  function renderPattern(height: number, names: PatternIconName[]) {
    if (!isMotionDisabled) {
      return <FlowingPattern groupHeight={height} names={names} startTime={patternStartTime} />;
    }

    return buildPatternIcons(height, names).map(({
      name, x, y, size, opacity,
    }) => (
      <svg
        className={styles.patternIcon}
        style={buildStyle(
          `left: ${x - size / 2}px`,
          `top: ${y - size / 2}px`,
          `width: ${size}px`,
          `height: ${size}px`,
          `opacity: ${opacity}`,
        )}
        viewBox="0 0 24 24"
        fill="none"
        stroke="#FFFFFF"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        {renderPatternIcon(name)}
      </svg>
    ));
  }
}

export default memo(StoryScene);

/**
 * The icon columns flowing on the clock of the whole presentation, so they go on through the pages, a paused page and
 * the previous page's background fading out over the next one alike
 */
const FlowingPattern = memo(({
  groupHeight, names, startTime,
}: {
  groupHeight: number;
  names: PatternIconName[];
  startTime?: number;
}) => {
  const ref = useRef<HTMLDivElement>();
  const flow: PatternFlow = useMemo(() => buildPatternFlow(groupHeight, names), [groupHeight, names]);

  useLayoutEffect(() => {
    const animations = Array.from(ref.current!.children, (element, i) => {
      const { phase, isRising } = flow.icons[i];
      const animation = element.animate(flow.keyframes, {
        duration: flow.duration * 1000,
        delay: -phase * 1000,
        iterations: Infinity,
        direction: isRising ? 'reverse' : 'normal',
      });
      if (startTime !== undefined) animation.startTime = startTime;

      return animation;
    });

    return () => animations.forEach((animation) => animation.cancel());
  }, [flow, startTime]);

  return (
    <div ref={ref} className={styles.patternFlow}>
      {flow.icons.map(({ name, x, y }) => (
        <svg
          className={styles.patternIcon}
          style={buildStyle(
            `left: ${x - PATTERN_ICON_SIZE / 2}px`,
            `top: ${y - PATTERN_ICON_SIZE / 2}px`,
            `width: ${PATTERN_ICON_SIZE}px`,
            `height: ${PATTERN_ICON_SIZE}px`,
            'opacity: 0',
          )}
          viewBox="0 0 24 24"
          fill="none"
          stroke="#FFFFFF"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          {renderPatternIcon(name)}
        </svg>
      ))}
    </div>
  );
});

/** The previous page at its last frame, leaving as this page takes over */
const FrozenScene = memo(({
  pageId, layout, leverage, exitMotion, isRtl,
}: {
  pageId: StoryPageId;
  layout: StageLayout;
  leverage?: number;
  exitMotion: StoryMotion;
  isRtl?: boolean;
}) => {
  const { motion, start } = useStoryTimeline(false, true);
  const {
    Scene, groupHeight, exitStops, exitOrigin,
  } = STORY_PAGES[pageId];

  useLayoutEffect(() => {
    requestForcedReflow(start);
  }, [start]);

  return (
    <div
      className={buildClassName(styles.stage, styles.sceneStage)}
      style={buildStyle(`height: ${groupHeight}px`, buildLayoutTransform(layout))}
      aria-hidden
      data-story-frozen
    >
      <div
        ref={exitStops && exitMotion(exitStops)}
        className={styles.stageContent}
        style={exitOrigin && `transform-origin: ${exitOrigin}`}
      >
        <Scene motion={motion} isRtl={isRtl} isFrozen frozenLeverage={leverage} exitMotion={exitMotion} />
      </div>
    </div>
  );
});

/** A pattern icon's strokes in its 24 × 24 box */
/** The previous page's background lies over this page's and fades out, shedding its filter */
function buildBackgroundFadeStops(lastFilter?: string): MotionStop[] {
  return [
    [0, { opacity: 1, filter: lastFilter ?? 'none' }, SHARED_EASE_IN_OUT],
    [HANDOFF_DURATION, { opacity: 0, filter: 'none' }],
  ];
}

function buildShiftStops({ x, y, scale }: StageShift): MotionStop[] {
  return [
    [0, { transform: `translate(${x}px, ${y}px) scale(${scale})` }, SHARED_EASE_IN_OUT],
    [HANDOFF_DURATION, { transform: 'none' }],
  ];
}

function buildLayoutTransform({ x, y, scale }: StageLayout) {
  return `transform: translate(${x}px, ${y}px) scale(${scale})`;
}

function snapToPixel(value: number) {
  return Math.floor(value * window.devicePixelRatio) / window.devicePixelRatio;
}
