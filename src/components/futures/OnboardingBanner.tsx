import type { ElementRef } from '../../lib/teact/teact';
import React, {
  memo, useEffect, useMemo, useRef, useState,
} from '../../lib/teact/teact';
import { withGlobal } from '../../global';

import type { Size, StorySourceMorph } from '../common/stories/storyMorph';
import type { PatternIconName } from './stories/helpers/storyBackground';
import type { ChartPoint } from './stories/helpers/storyChart';

import buildClassName from '../../util/buildClassName';
import buildStyle from '../../util/buildStyle';
import { compositeCssColors, parseCssColor } from '../../util/colors';
import { lerp } from '../../util/math';
import { BACKGROUND_COLORS, buildMeshPolygons, MESH_COLORS } from './stories/helpers/storyBackground';
import {
  buildSmoothPath, createChartScale, getPaddedRange, toChartPoints, translate,
} from './stories/helpers/storyChart';
import { FALL_PRICES, HISTORY_PRICES, RISE_PRICES } from './stories/helpers/storySeries';

import useIsMotionDisabled from '../../hooks/useIsMotionDisabled';
import useLang from '../../hooks/useLang';
import useUniqueId from '../../hooks/useUniqueId';

import Button from '../ui/Button';
import { renderPatternIcon } from './stories/PatternIcon';
import {
  buildAreaPath,
  CARD_BACKGROUND,
  CARD_RADIUS,
  CHART_CARD_HEIGHT,
  ChartSeries,
  COLOR_ACCENT,
  COLOR_GREEN,
  COLOR_RED,
  formatUsd,
  GROUP_WIDTH,
  INTRO_PLOT_HEIGHT,
  PLOT_TOP,
} from './stories/scenes/StoryParts';

import styles from './OnboardingBanner.module.scss';
import sceneStyles from './stories/scenes/Scene.module.scss';

import bitcoinLogoUrl from '../../assets/blockchain/chain_bitcoin.svg';

interface OwnProps {
  ref?: ElementRef<HTMLElement>;
  onOpen: NoneToVoidFunction;
  onClose: NoneToVoidFunction;
}

interface StateProps {
  animationLevel: number;
}

/** The approved boards' layout of a banner `width` wide: the text's start and width, and where the card stands */
interface Metrics {
  isWide: boolean;
  textX: number;
  textWidth: number;
  /** On a phone the title runs on over the card's side, up to the close button, as the card starts under it */
  titleWidth: number;
  cardX: number;
  cardTop: number;
  cardOverhang: number;
  cardScale: number;
}

// From this width the banner lays out as on a tablet: the text block centered and the card from the middle
const WIDE_WIDTH = 560;
// The phone banner the boards draw, whose size the banner takes before it is measured
const BOARD_SIZE: Size = { width: 370, height: 182 };
// The card runs this far under the banner's bottom edge, out of view
const CARD_BLEED = 60;
// On a phone the text starts this far from the top
const PHONE_TEXT_TOP = 20;
// The card's plot starts under its header and ends this far above the banner's edge
const PLOT_START = 66;
const PLOT_END_INSET = 10;
// The intro's mesh at the banner's size: its polygons spread 0.3 of the longer side past each edge and blurred by 0.2
// of the shorter one
const MESH_OVERSCAN = 0.3;
const MESH_BLUR = 0.2;
// On a tablet the intro's icons stand in a column beside the card, as they flank the story's card, its middle this far
// from the card and level with what shows of the card, growing and strengthening down it
const PATTERN_ICONS: PatternIconName[] = ['infinity', 'up', 'down'];
const PATTERN = [[12, 0.2], [13, 0.28], [14, 0.37], [15, 0.46]];
const PATTERN_GAP = 32;
const PATTERN_STEP = 36;
// The title's line and the room the close button keeps at the end of it
const TITLE_LINE_HEIGHT = 28;
const CLOSE_RESERVE = 48;

function OnboardingBanner({
  ref, animationLevel, onOpen, onClose,
}: OwnProps & StateProps) {
  const lang = useLang();
  const gradientId = useUniqueId('perps-onboarding-banner-');
  const isMotionDisabled = useIsMotionDisabled(animationLevel);
  const titleRef = useRef<HTMLHeadingElement>();
  const [size, setSize] = useState<Size>(BOARD_SIZE);
  const [titleHeight, setTitleHeight] = useState(TITLE_LINE_HEIGHT);
  const metrics = getMetrics(size.width);
  const isRtl = lang.isRtl;

  useEffect(() => {
    const element = ref?.current;
    if (!element) return undefined;

    const title = titleRef.current;
    const observer = new ResizeObserver((entries) => {
      for (const { target, borderBoxSize: [box] } of entries) {
        const width = box.inlineSize;
        const height = box.blockSize;
        // A banner that has left the screen has no size, and keeps its layout while it fades out
        if (!width || !height) continue;

        if (target === title) {
          setTitleHeight(height);
        } else {
          setSize((current) => (current.width === width && current.height === height ? current : { width, height }));
        }
      }
    });
    observer.observe(element);
    if (title) observer.observe(title);

    return () => observer.disconnect();
  }, [ref]);

  const meshPolygons = useMemo(() => {
    return buildMeshPolygons(size.width, size.height, Math.max(size.width, size.height) * MESH_OVERSCAN);
  }, [size]);

  // The card starts 6 px under a title that takes more than one line
  const cardTop = metrics.isWide ? metrics.cardTop : Math.max(metrics.cardTop, PHONE_TEXT_TOP + titleHeight + 6);
  const cardWidth = size.width - metrics.cardX + metrics.cardOverhang;
  const visibleHeight = size.height - cardTop;
  const card = useMemo(() => {
    return buildCard(cardWidth / metrics.cardScale, visibleHeight / metrics.cardScale);
  }, [cardWidth, visibleHeight, metrics.cardScale]);
  const cardLeft = isRtl ? size.width - metrics.cardX - cardWidth : metrics.cardX;

  return (
    <section
      ref={ref}
      className={buildClassName(styles.root, metrics.isWide && styles.wide)}
      onClick={onOpen}
      style={buildStyle(
        `--text-x: ${metrics.textX}px`,
        `--text-width: ${metrics.textWidth}px`,
        `--title-width: ${metrics.titleWidth}px`,
      )}
    >
      <div className={styles.background} aria-hidden>
        <svg
          className={buildClassName(styles.mesh, !isMotionDisabled && styles.drifting)}
          style={`filter: blur(${Math.min(size.width, size.height) * MESH_BLUR}px)`}
          viewBox={`0 0 ${size.width} ${size.height}`}
          preserveAspectRatio="none"
          data-story-part="background"
        >
          {meshPolygons.map(({ color, points }) => (
            <polygon points={points} fill={MESH_COLORS.blue[color]} />
          ))}
        </svg>
        {metrics.isWide && renderPattern()}
        <div
          className={styles.card}
          style={buildStyle(
            `left: ${cardLeft}px`,
            `top: ${cardTop}px`,
            `transform: scale(${metrics.cardScale})`,
          )}
          data-story-part="card"
          data-card-width={card.width}
          data-card-height={card.height}
          data-plot-height={card.plotHeight}
        >
          {renderCard()}
        </div>
      </div>
      <div className={styles.text}>
        <h2 ref={titleRef} className={styles.title} data-story-part="title">{lang('PerpsOnboardingTitle')}</h2>
        <p className={styles.description} data-story-part="body">{lang('PerpsOnboardingDescription')}</p>
      </div>
      {/* The whole banner opens the stories, so the button's click goes on to it */}
      <button type="button" className={styles.button} data-story-part="button">
        {lang('PerpsOnboardingOpen')}
      </button>
      <Button
        isSimple
        isRound
        shouldStopPropagation
        className={styles.close}
        ariaLabel={lang('Close')}
        onClick={onClose}
      >
        <i className="icon-close" aria-hidden data-story-part="close" />
      </Button>
    </section>
  );

  function renderPattern() {
    const centerX = metrics.cardX - PATTERN_GAP;
    const x = isRtl ? size.width - centerX : centerX;
    const top = (metrics.cardTop + size.height - PATTERN_STEP * (PATTERN.length - 1)) / 2;

    return PATTERN.map(([iconSize, opacity], index) => (
      <svg
        className={styles.patternIcon}
        data-story-part="pattern"
        style={buildStyle(
          `left: ${x - iconSize / 2}px`,
          `top: ${top + PATTERN_STEP * index - iconSize / 2}px`,
          `width: ${iconSize}px`,
          `height: ${iconSize}px`,
          `opacity: ${opacity}`,
        )}
        viewBox="0 0 24 24"
        fill="none"
        stroke="#FFFFFF"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        {renderPatternIcon(PATTERN_ICONS[index % PATTERN_ICONS.length])}
      </svg>
    ));
  }

  function renderCard() {
    return (
      <div
        className={styles.cardSurface}
        style={buildStyle(
          `width: ${card.width}px`,
          `height: ${card.height}px`,
          `border-radius: ${CARD_RADIUS}px`,
          `background-color: ${CARD_BACKGROUND}`,
        )}
      >
        <div className={sceneStyles.chartHeader}>
          <img src={bitcoinLogoUrl} alt="" className={sceneStyles.chartLogo} />
          <div className={sceneStyles.chartHeading}>
            <span className={sceneStyles.priceLabel}>{lang('Price')}</span>
            <span className={sceneStyles.price}>{formatUsd(HISTORY_PRICES[HISTORY_PRICES.length - 1], true)}</span>
          </div>
        </div>
        <svg
          className={styles.plot}
          style={`top: ${PLOT_START}px; width: ${card.width}px; height: ${card.plotHeight}px`}
          width={card.width}
          height={card.plotHeight}
          viewBox={`0 0 ${card.width} ${card.plotHeight}`}
          fill="none"
        >
          <ChartSeries
            points={card.history}
            color={COLOR_ACCENT}
            plotHeight={card.plotHeight}
            gradientId={gradientId}
          />
          {card.branches.map(({ points, color }) => (
            <path
              d={buildSmoothPath(points)}
              stroke={color}
              stroke-width="3"
              stroke-linecap="round"
              stroke-dasharray="8 7"
            />
          ))}
          {card.branches.map(({ points, color }) => (
            <g style={`transform: ${translate(...points[points.length - 1])}`}>
              <circle r="6" fill="#FFFFFF" />
              <circle r="4" fill={color} />
            </g>
          ))}
          <g style={`transform: ${translate(...card.now)}`}>
            {!isMotionDisabled && (
              <>
                <circle className={styles.halo} r="8.125" stroke={COLOR_ACCENT} stroke-width="2.5" />
                <circle
                  className={buildClassName(styles.halo, styles.haloLate)}
                  r="8.125"
                  stroke={COLOR_ACCENT}
                  stroke-width="2.5"
                />
              </>
            )}
            <g className={sceneStyles.tipShadow}>
              <circle r="9" fill="#FFFFFF" />
              <circle r="6" fill={COLOR_ACCENT} />
            </g>
          </g>
        </svg>
      </div>
    );
  }
}

export default memo(withGlobal<OwnProps>((global): StateProps => ({
  animationLevel: global.settings.animationLevel,
}))(OnboardingBanner));

/** The banner turns into the stories' first page part by part, its card growing into the intro's whole card */
export const ONBOARDING_BANNER_MORPH: StorySourceMorph = {
  growPart: (name, copy) => (name === 'card' ? prepareCardGrowth(copy) : undefined),
};

function getMetrics(width: number): Metrics {
  const isWide = width >= WIDE_WIDTH;
  const textX = isWide ? 28 : 20;
  const cardX = isWide ? Math.max(width / 2, width - 328) : Math.round((width * 206) / 370);
  const textWidth = Math.max(1, isWide ? Math.min(300, cardX - textX - 64) : cardX - textX - 12);

  return {
    isWide,
    textX,
    textWidth,
    titleWidth: isWide ? textWidth : Math.max(textWidth, width - textX - CLOSE_RESERVE),
    cardX,
    cardTop: isWide ? 52 : 54,
    cardOverhang: isWide ? 32 : 26,
    cardScale: isWide ? 0.85 : 0.75,
  };
}

/** The intro's chart card in the stories' units, `width` wide and shown down to `visibleHeight` */
function buildCard(width: number, visibleHeight: number) {
  const plotHeight = Math.max(1, visibleHeight - PLOT_START - PLOT_END_INSET);

  return {
    width,
    height: visibleHeight + CARD_BLEED,
    plotHeight,
    ...buildChart(width, plotHeight),
  };
}

/** The intro's chart, its history and both projections, in a plot `width` × `plotHeight` */
function buildChart(width: number, plotHeight: number) {
  const scale = createChartScale(
    width,
    plotHeight,
    HISTORY_PRICES.length + RISE_PRICES.length - 2,
    getPaddedRange(HISTORY_PRICES, RISE_PRICES, FALL_PRICES),
  );
  const history = toChartPoints(scale, HISTORY_PRICES, 0);

  return {
    history,
    now: history[history.length - 1],
    branches: [
      { points: toChartPoints(scale, RISE_PRICES, HISTORY_PRICES.length - 1), color: COLOR_GREEN },
      { points: toChartPoints(scale, FALL_PRICES, HISTORY_PRICES.length - 1), color: COLOR_RED },
    ],
  };
}

/**
 * Prepares the copy of the banner's `card` to grow into the intro's card at its end, which the banner shows the top of:
 * the card grows to the intro's size, and its chart is drawn anew for the plot's size at each step. Toward another page's
 * card, it grows to that card's size, the plot filling what the header leaves.
 */
function prepareCardGrowth(card: HTMLElement) {
  const surface = card.firstElementChild as HTMLElement | null;
  const plot = surface?.querySelector('svg');
  if (!surface || !plot) return undefined;

  const width = Number(card.dataset.cardWidth);
  const height = Number(card.dataset.cardHeight);
  const plotHeight = Number(card.dataset.plotHeight);
  // The area and the line of the history, then the projections' lines, and their ends and the tip
  const [area, line, ...projections] = Array.from(plot.querySelectorAll<SVGPathElement>(':scope > path'));
  const marks = Array.from(plot.querySelectorAll<SVGGElement>(':scope > g'));
  // The copy is drawn as the story's card looks over the stories' background, so that it covers the story's card, and
  // the story's card it, without the two glasses adding up where they cross
  surface.style.backgroundColor = compositeCssColors(
    parseCssColor(BACKGROUND_COLORS.blue)!, [parseCssColor(CARD_BACKGROUND)!],
  );

  return (share: number, size: Size) => {
    const toWidth = size.width || GROUP_WIDTH;
    const toHeight = size.height || CHART_CARD_HEIGHT;
    const shownWidth = lerp(width, toWidth, share);
    const shownPlotHeight = lerp(plotHeight, Math.max(1, INTRO_PLOT_HEIGHT + toHeight - CHART_CARD_HEIGHT), share);
    const chart = buildChart(shownWidth, shownPlotHeight);
    const ends: ChartPoint[] = [...chart.branches.map(({ points }) => points[points.length - 1]), chart.now];

    surface.style.width = `${shownWidth}px`;
    surface.style.height = `${lerp(height, toHeight, share)}px`;
    plot.style.top = `${lerp(PLOT_START, PLOT_TOP, share)}px`;
    plot.style.width = `${shownWidth}px`;
    plot.style.height = `${shownPlotHeight}px`;
    plot.setAttribute('viewBox', `0 0 ${shownWidth} ${shownPlotHeight}`);
    area?.setAttribute('d', buildAreaPath(chart.history, shownPlotHeight));
    line?.setAttribute('d', buildSmoothPath(chart.history));
    chart.branches.forEach(({ points }, i) => projections[i]?.setAttribute('d', buildSmoothPath(points)));
    marks.forEach((mark, i) => {
      if (ends[i]) mark.style.transform = translate(...ends[i]);
    });
  };
}
