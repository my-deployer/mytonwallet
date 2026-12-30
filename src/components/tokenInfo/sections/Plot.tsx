import type { TeactNode } from '../../../lib/teact/teact';
import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../../../lib/teact/teact';

import type { ApiHistoryList } from '../../../api/types';

import buildClassName from '../../../util/buildClassName';
import { formatActivityPeriod, SECOND } from '../../../util/dateFormat';
import { lerp } from '../../../util/math';
import { toNativeDigits } from '../../../util/nativeDigits';
import useTelegramMiniAppSwipeToClose from '../../../util/telegram/hooks/useTelegramMiniAppSwipeToClose';
import { IS_TOUCH_ENV } from '../../../util/windowEnvironment';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import useUniqueId from '../../../hooks/useUniqueId';

import styles from './Plot.module.scss';

interface Point {
  x: number;
  y: number;
}

export interface PlotMarker {
  key: string;
  /** Unix seconds, as in `prices` */
  time: number;
  /** Without it the marker stands on the line */
  price?: number;
  tone: 'positive' | 'negative';
}

export interface PlotLevel {
  key: string;
  price: number;
  label: string;
  tone?: 'negative';
}

export interface PlotAnnotations {
  markers: PlotMarker[];
  levels: PlotLevel[];
}

interface OwnProps {
  prices: ApiHistoryList;
  /** How many leading prices belong to the underlying stock rather than the token */
  backfillCount?: number;
  /** `-1` when the pointer is away from the plot */
  selectedIndex: number;
  annotations?: PlotAnnotations;
  /** Fills the bubble that opens next to the selection with the markers of `keys`, the newest first */
  renderMarkerDetails?: (keys: string[]) => TeactNode;
  className?: string;
  onSelectIndex: (index: number) => void;
}

interface Scale {
  minValue: number;
  maxValue: number;
  valueRange: number;
  firstTimestamp: number;
  lastTimestamp: number;
  timeSpan: number;
  plotWidth: number;
}

/** A cubic Bézier segment of the line */
interface Curve {
  start: Point;
  control1: Point;
  control2: Point;
  end: Point;
}

type PlacedMarker = PlotMarker & Point;

/** Markers too close to stand apart, at the place of the middle one. A lone marker is a cluster of its own. */
interface MarkerCluster extends Point {
  /** Oldest first */
  markers: PlacedMarker[];
}

type PlacedLevel = PlotLevel & {
  lineY?: number;
  labelY: number;
  pinnedDirection?: 'up' | 'down';
};

interface PlacedAnnotations {
  clusters: MarkerCluster[];
  levels: PlacedLevel[];
}

const HEIGHT = 94;
// Keeps the end dot and its stroke inside the viewport
const EDGE_PADDING = 4;
const PLOT_HEIGHT = HEIGHT - EDGE_PADDING * 2;
const DOT_RADIUS = 3;
const SMOOTHING = 0.0001;
const MIN_VALUE_RANGE = 1e-9;
const DIMMED_OPACITY = 0.25;
const BACKFILL_OPACITY = 0.4;
const LEVEL_LABEL_SPACING = 18; // 1.125 rem
const MARKER_HIT_RADIUS = 10; // 0.625 rem
const CLUSTER_DISTANCE = 18; // 1.125 rem, the size of a cluster
const MAX_CLUSTER_COUNT = 99;
// From the middle of the marker
const DETAILS_GAP = 16; // 1 rem
const CLUSTER_DETAILS_GAP = 22; // 1.375 rem
const DETAILS_SIDE_ROOM = 230; // Enough for a bubble with a long amount
const MAX_DETAIL_ROWS = 4;
// Halving a curve this many times finds a place on it to a thousandth of a pixel
const CURVE_SEARCH_STEPS = 20;

function Plot({
  prices, backfillCount = 0, selectedIndex, annotations, renderMarkerDetails, className, onSelectIndex,
}: OwnProps) {
  const lang = useLang();
  const containerRef = useRef<HTMLDivElement>();
  const [width, setWidth] = useState(0);

  const gradientId = useUniqueId('token-plot-gradient-');
  const pastClipId = useUniqueId('token-plot-past-');
  const restClipId = useUniqueId('token-plot-rest-');
  const backfillClipId = useUniqueId('token-plot-backfill-');
  const tokenClipId = useUniqueId('token-plot-token-');

  const { disableSwipeToClose, enableSwipeToClose } = useTelegramMiniAppSwipeToClose();

  // Leaving the screen mid-touch must not keep the gesture disabled
  useEffect(() => enableSwipeToClose, [enableSwipeToClose]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;

    // The observer entry carries the size, so no layout read is needed
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  const markers = annotations?.markers;
  const scale = useMemo(
    () => (prices.length && width ? buildScale(prices, width, markers) : undefined),
    [prices, width, markers],
  );
  const points = useMemo(() => scale && buildPoints(prices, scale), [prices, scale]);

  const curves = useMemo(() => points && buildCurves(points), [points]);

  // The paths depend on the data alone, while scrubbing only moves the clips and the dot
  const paths = useMemo(() => {
    if (!points || !curves) return undefined;

    const line = buildLinePath(points, curves);
    const lastPoint = points[points.length - 1];

    return { line, area: `${line} L ${lastPoint.x} ${HEIGHT} L ${points[0].x} ${HEIGHT} Z` };
  }, [points, curves]);

  const placedAnnotations = useMemo((): PlacedAnnotations | undefined => {
    if (!annotations || !scale || !points || !curves) return undefined;

    return {
      clusters: buildClusters(placeMarkers(annotations.markers, scale, points, curves)),
      levels: placeLevels(annotations.levels, scale),
    };
  }, [annotations, scale, points, curves]);

  const handleMove = useLastCallback((e: React.MouseEvent<HTMLDivElement> | React.TouchEvent<HTMLDivElement>) => {
    if (!points || points.length < 2) return;

    const { left } = e.currentTarget.getBoundingClientRect();
    const { clientX } = 'touches' in e ? e.touches[0] : e;

    onSelectIndex(findClosestIndex(points, clientX - left));
  });

  const handleTouchStart = useLastCallback((e: React.TouchEvent<HTMLDivElement>) => {
    handleMove(e);

    disableSwipeToClose();
  });

  const handleLeave = useLastCallback(() => {
    onSelectIndex(-1);

    enableSwipeToClose();
  });

  function renderSeries({ line, area }: { line: string; area: string }, isScrubbing: boolean) {
    return isScrubbing ? (
      <>
        <g clip-path={`url(#${pastClipId})`}>
          <path d={area} fill={`url(#${gradientId})`} />
          <path d={line} className={styles.line} />
        </g>
        <g clip-path={`url(#${restClipId})`} opacity={DIMMED_OPACITY}>
          <path d={area} fill={`url(#${gradientId})`} />
          <path d={line} className={styles.line} />
        </g>
      </>
    ) : (
      <>
        <path d={area} fill={`url(#${gradientId})`} />
        <path d={line} className={styles.line} />
      </>
    );
  }

  function renderPlot(allPoints: Point[], plotPaths: { line: string; area: string }) {
    const isScrubbing = selectedIndex >= 0 && selectedIndex < allPoints.length;
    const activeIndex = isScrubbing ? selectedIndex : allPoints.length - 1;
    const activePoint = allPoints[activeIndex];
    // The stock part runs up to the first token price, so the line stays continuous across the launch
    const launchX = backfillCount > 0 && backfillCount < allPoints.length ? allPoints[backfillCount].x : undefined;
    // A token without prices of its own in the period shows only the stock, which stays dimmed as a whole
    const seriesOpacity = backfillCount >= allPoints.length ? BACKFILL_OPACITY : undefined;
    const selectedCluster = isScrubbing && renderMarkerDetails && placedAnnotations
      ? findClusterNear(placedAnnotations.clusters, activePoint.x, getMarkerHitRadius(scale!, allPoints.length))
      : undefined;
    const dotY = findLineY(allPoints, curves!, activePoint.x);
    // The dot would peep out from behind the marker that stands for it. A trade off the line leaves it in view.
    const isDotCovered = selectedCluster
      && Math.hypot(selectedCluster.x - activePoint.x, selectedCluster.y - dotY) <= MARKER_HIT_RADIUS;

    return (
      <>
        <svg
          width={width}
          height={HEIGHT}
          viewBox={`0 0 ${width} ${HEIGHT}`}
          xmlns="http://www.w3.org/2000/svg"
          role="presentation"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" style="stop-color: var(--color-accent); stop-opacity: 0.1" />
              <stop offset="1" style="stop-color: var(--color-accent); stop-opacity: 0" />
            </linearGradient>
            {isScrubbing && (
              <clipPath id={pastClipId}>
                <rect x="0" y="0" width={activePoint.x} height={HEIGHT} />
              </clipPath>
            )}
            {isScrubbing && (
              <clipPath id={restClipId}>
                <rect x={activePoint.x} y="0" width={Math.max(0, width - activePoint.x)} height={HEIGHT} />
              </clipPath>
            )}
            {launchX !== undefined && (
              <clipPath id={backfillClipId}>
                <rect x="0" y="0" width={launchX} height={HEIGHT} />
              </clipPath>
            )}
            {launchX !== undefined && (
              <clipPath id={tokenClipId}>
                <rect x={launchX} y="0" width={Math.max(0, width - launchX)} height={HEIGHT} />
              </clipPath>
            )}
          </defs>

          {placedAnnotations?.levels.map((level) => level.lineY !== undefined && (
            <line
              key={level.key}
              className={buildClassName(styles.levelLine, level.tone === 'negative' && styles.levelLineNegative)}
              x1="0"
              y1={level.lineY}
              x2={width}
              y2={level.lineY}
            />
          ))}

          {launchX === undefined ? (
            <g opacity={seriesOpacity}>
              {renderSeries(plotPaths, isScrubbing)}
            </g>
          ) : (
            <>
              <g clip-path={`url(#${backfillClipId})`} opacity={BACKFILL_OPACITY}>
                {renderSeries(plotPaths, isScrubbing)}
              </g>
              <g clip-path={`url(#${tokenClipId})`}>
                {renderSeries(plotPaths, isScrubbing)}
              </g>
            </>
          )}

          {!isDotCovered && (
            <circle
              className={styles.dot}
              cx={activePoint.x}
              cy={dotY}
              r={DOT_RADIUS}
              opacity={activeIndex < backfillCount ? BACKFILL_OPACITY : undefined}
            />
          )}
        </svg>

        {placedAnnotations && renderAnnotations(
          placedAnnotations,
          isScrubbing ? activePoint.x : undefined,
          selectedCluster,
        )}
        {selectedCluster && renderDetails(selectedCluster)}
      </>
    );
  }

  function renderAnnotations(
    { clusters, levels }: PlacedAnnotations, dimmedAfterX?: number, selectedCluster?: MarkerCluster,
  ) {
    return (
      <>
        {levels.map((level) => (
          <span
            key={level.key}
            className={buildClassName(styles.levelLabel, level.tone === 'negative' && styles.levelLabelNegative)}
            style={`top: ${level.labelY}px`}
            aria-hidden
          >
            {level.pinnedDirection && (
              <i
                className={buildClassName('icon-chevron-down', level.pinnedDirection === 'up' && styles.levelChevronUp)}
              />
            )}
            {level.label}
          </span>
        ))}
        {clusters.map((cluster) => {
          const { markers, x, y } = cluster;
          const { tone } = markers[0];
          // The browser draws the disc of a cluster at whole pixels but not its digits, which would leave them off its middle
          const isLone = markers.length === 1;

          return (
            <span
              key={markers[0].key}
              className={buildClassName(
                styles.marker,
                !isLone && styles.markerCluster,
                markers.every((marker) => marker.tone === tone)
                && (tone === 'positive' ? styles.markerPositive : styles.markerNegative),
                dimmedAfterX !== undefined && x > dimmedAfterX && cluster !== selectedCluster && styles.markerDimmed,
                cluster === selectedCluster && styles.markerSelected,
              )}
              style={`left: ${isLone ? x : Math.round(x)}px; top: ${isLone ? y : Math.round(y)}px`}
              aria-hidden
            >
              {!isLone && (
                <span className={styles.markerCount}>
                  {toNativeDigits(markers.length > MAX_CLUSTER_COUNT ? `${MAX_CLUSTER_COUNT}+` : `${markers.length}`)}
                </span>
              )}
            </span>
          );
        })}
      </>
    );
  }

  function renderDetails({ markers, x, y: clusterY }: MarkerCluster) {
    // The number of the rest takes a row of its own, so it never stands for a single marker that would fit there
    const shownCount = markers.length > MAX_DETAIL_ROWS ? MAX_DETAIL_ROWS - 1 : markers.length;
    const shownMarkers = markers.slice(-shownCount).reverse();
    const hiddenCount = markers.length - shownCount;
    const startTs = markers[0].time * SECOND;
    const endTs = markers[markers.length - 1].time * SECOND;
    // A finger covers what is level with the marker, so the bubble stays at the top on touch devices
    const y = IS_TOUCH_ENV ? 0 : clusterY;
    // The line past the selection is dimmed, so the bubble opens over it wherever it has room
    const isAfter = width - x >= Math.min(DETAILS_SIDE_ROOM, width / 2);
    const gap = markers.length > 1 ? CLUSTER_DETAILS_GAP : DETAILS_GAP;
    const room = (isAfter ? width - x : x) - gap;
    const shiftY = `clamp(${-y}px, -50%, calc(${HEIGHT - y}px - 100%))`;
    const style = `${isAfter ? 'left' : 'right'}: ${(isAfter ? x : width - x) + gap}px; top: ${y}px; `
      + `max-width: ${room}px; transform: translateY(${shiftY})`;

    return (
      <div className={styles.details} style={style} aria-hidden>
        <div className={styles.detailsNote}>{formatActivityPeriod(lang.code!, startTs, endTs)}</div>
        {renderMarkerDetails!(shownMarkers.map(({ key }) => key))}
        {hiddenCount > 0 && <div className={styles.detailsNote}>{toNativeDigits(`+${hiddenCount}`)}</div>}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={buildClassName(styles.root, className)}
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
      onTouchStart={handleTouchStart}
      onTouchMove={handleMove}
      onTouchEnd={handleLeave}
      onTouchCancel={handleLeave}
    >
      {points && paths && renderPlot(points, paths)}
    </div>
  );
}

function buildScale(prices: ApiHistoryList, width: number, markers?: PlotMarker[]): Scale {
  const firstTimestamp = prices[0][0];
  const lastTimestamp = prices[prices.length - 1][0];

  let minValue = Infinity;
  let maxValue = -Infinity;
  for (const [, value] of prices) {
    if (value < minValue) minValue = value;
    if (value > maxValue) maxValue = value;
  }
  for (const { time, price } of markers ?? []) {
    if (price === undefined || time < firstTimestamp) continue;
    if (price < minValue) minValue = price;
    if (price > maxValue) maxValue = price;
  }

  return {
    minValue,
    maxValue,
    valueRange: Math.max(MIN_VALUE_RANGE, maxValue - minValue),
    firstTimestamp,
    lastTimestamp,
    // Points are spaced by time, so a stock backfill of trading days and a daily token series share one scale
    timeSpan: lastTimestamp - firstTimestamp,
    plotWidth: Math.max(0, width - EDGE_PADDING * 2),
  };
}

function buildPoints(prices: ApiHistoryList, scale: Scale) {
  return prices.map(([timestamp, value]): Point => ({ x: getX(scale, timestamp), y: getY(scale, value) }));
}

function placeMarkers(markers: PlotMarker[], scale: Scale, points: Point[], curves: Curve[]) {
  return markers
    .filter(({ time }) => time >= scale.firstTimestamp)
    .sort((a, b) => a.time - b.time)
    .map((marker): PlacedMarker => {
      const x = getX(scale, Math.min(marker.time, scale.lastTimestamp));

      return { ...marker, x, y: marker.price === undefined ? findLineY(points, curves, x) : getY(scale, marker.price) };
    });
}

function placeLevels(levels: PlotLevel[], scale: Scale) {
  const middleValue = (scale.minValue + scale.maxValue) / 2;
  const byDistance = [...levels].sort((a, b) => Math.abs(b.price - middleValue) - Math.abs(a.price - middleValue));
  const placed: PlacedLevel[] = [];

  for (const level of byDistance) {
    const pinnedDirection = getPinnedDirection(level.price, scale);
    const y = pinnedDirection === 'up'
      ? EDGE_PADDING
      : pinnedDirection === 'down' ? EDGE_PADDING + PLOT_HEIGHT : getY(scale, level.price);
    let labelY = y;
    for (const other of placed) {
      if (Math.abs(other.labelY - labelY) < LEVEL_LABEL_SPACING) {
        labelY = labelY > HEIGHT / 2 ? other.labelY - LEVEL_LABEL_SPACING : other.labelY + LEVEL_LABEL_SPACING;
      }
    }

    placed.push({ ...level, lineY: pinnedDirection ? undefined : y, labelY, pinnedDirection });
  }

  return placed.reverse();
}

function getPinnedDirection(price: number, scale: Scale) {
  if (price > scale.maxValue) return 'up';
  if (price < scale.minValue) return 'down';
  return undefined;
}

function getX(scale: Scale, timestamp: number) {
  return EDGE_PADDING + (scale.timeSpan ? ((timestamp - scale.firstTimestamp) / scale.timeSpan) * scale.plotWidth : 0);
}

function getY(scale: Scale, value: number) {
  return EDGE_PADDING + PLOT_HEIGHT - ((value - scale.minValue) / scale.valueRange) * PLOT_HEIGHT;
}

function findClosestIndex(points: Point[], x: number) {
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (points[middle].x < x) low = middle + 1;
    else high = middle;
  }

  return low > 0 && x - points[low - 1].x < points[low].x - x ? low - 1 : low;
}

function buildClusters(markers: PlacedMarker[]) {
  const clusters: MarkerCluster[] = [];

  for (const marker of markers) {
    const last = clusters[clusters.length - 1];
    if (last && marker.x - last.x < CLUSTER_DISTANCE) {
      last.markers.push(marker);
      // The place of a marker is on the line, which a place between two markers can miss
      const { x, y } = last.markers[Math.floor(last.markers.length / 2)];
      last.x = x;
      last.y = y;
    } else {
      clusters.push({ x: marker.x, y: marker.y, markers: [marker] });
    }
  }

  return clusters;
}

/** The nearest of the clusters whose markers stand within `radius` of `x` */
function findClusterNear(clusters: MarkerCluster[], x: number, radius: number) {
  let nearest: MarkerCluster | undefined;

  for (const cluster of clusters) {
    const { markers } = cluster;
    if (x < markers[0].x - radius || x > markers[markers.length - 1].x + radius) continue;
    if (!nearest || Math.abs(cluster.x - x) <= Math.abs(nearest.x - x)) nearest = cluster;
  }

  return nearest;
}

function getMarkerHitRadius(scale: Scale, pointCount: number) {
  return Math.max(MARKER_HIT_RADIUS, scale.plotWidth / Math.max(1, pointCount - 1) / 2);
}

/**
 * A B-spline through the samples: every vertex is approached by a cubic segment, which rounds the
 * corners without letting the curve drift away from the actual prices. The last curve stops short of
 * the last sample, and a straight line covers the rest.
 */
function buildCurves(points: Point[]) {
  const curves: Curve[] = [];
  if (points.length === 1) return curves;

  const lastIndex = points.length - 1;
  const first = points[0];
  const distance = { x: points[lastIndex].x - first.x, y: points[lastIndex].y - first.y };

  function getBasisPoint(index: number) {
    const clamped = Math.max(0, Math.min(index, lastIndex));
    const point = points[clamped];
    const ratio = 1 - SMOOTHING;
    const tangent = clamped / lastIndex;

    return {
      x: ratio * point.x + (1 - ratio) * (first.x + tangent * distance.x),
      y: ratio * point.y + (1 - ratio) * (first.y + tangent * distance.y),
    };
  }

  let start: Point = first;
  for (let index = 1; index <= points.length; index++) {
    const current = getBasisPoint(index);
    const minus1 = getBasisPoint(index - 1);
    const minus2 = getBasisPoint(index - 2);
    const end = {
      x: (minus2.x + 4 * minus1.x + current.x) / 6,
      y: (minus2.y + 4 * minus1.y + current.y) / 6,
    };

    curves.push({
      start,
      control1: { x: (2 * minus2.x + minus1.x) / 3, y: (2 * minus2.y + minus1.y) / 3 },
      control2: { x: (minus2.x + 2 * minus1.x) / 3, y: (minus2.y + 2 * minus1.y) / 3 },
      end,
    });
    start = end;
  }

  return curves;
}

function buildLinePath(points: Point[], curves: Curve[]) {
  const first = points[0];
  const last = points[points.length - 1];

  let path = `M ${first.x} ${first.y}`;
  for (const { control1, control2, end } of curves) {
    path += ` C ${control1.x} ${control1.y} ${control2.x} ${control2.y} ${end.x} ${end.y}`;
  }
  path += ` L ${last.x} ${last.y}`;

  return path;
}

/** The height of the drawn line at `x`, which the smoothing keeps away from the samples and from straight lines */
function findLineY(points: Point[], curves: Curve[], x: number) {
  const last = points[points.length - 1];
  if (!curves.length || x >= last.x) return last.y;

  const curve = curves.find(({ end }) => x <= end.x);
  if (!curve) {
    const { end } = curves[curves.length - 1];
    return lerp(end.y, last.y, (x - end.x) / (last.x - end.x));
  }

  let low = 0;
  let high = 1;
  for (let step = 0; step < CURVE_SEARCH_STEPS; step++) {
    const middle = (low + high) / 2;
    if (getCurveValue(curve, 'x', middle) < x) low = middle;
    else high = middle;
  }

  return getCurveValue(curve, 'y', low);
}

function getCurveValue({ start, control1, control2, end }: Curve, axis: 'x' | 'y', progress: number) {
  const rest = 1 - progress;

  return rest ** 3 * start[axis]
    + 3 * rest ** 2 * progress * control1[axis]
    + 3 * rest * progress ** 2 * control2[axis]
    + progress ** 3 * end[axis];
}

export default memo(Plot);
