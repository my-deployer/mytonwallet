import React, {
  memo, useEffect, useRef, useState,
} from '../../lib/teact/teact';

import type { AgentSnowfall as AgentSnowfallModel, AgentSnowfallImages } from './helpers/agentSnowfall';
import type { AgentSnowfallLayers, AgentSnowLayer } from './helpers/agentSnowfallLayers';

import { forceMutation } from '../../lib/fasterdom/fasterdom';
import { EARLY_FRAME_MARGIN_MS } from '../../util/card/surfaceLight';
import { getCappedPixelRatio, watchPixelRatio } from '../../util/pixelRatio';
import { getIsDarkTheme } from './helpers/agentGlowPalette';
import { createAgentSnowfall, renderAgentSnowfallImages } from './helpers/agentSnowfall';
import { createAgentSnowLayer, placeAgentSnowLayer, resizeAgentSnowLayer } from './helpers/agentSnowfallLayers';

import useIsPageVisible from '../../hooks/useIsPageVisible';
import useLastCallback from '../../hooks/useLastCallback';
import { useStateRef } from '../../hooks/useStateRef';

import styles from './AgentSnowfall.module.scss';

interface OwnProps {
  layers: AgentSnowfallLayers;
  /** The chat is the screen shown. Snow that falls in begins only then, so that the user sees it begin. */
  isActive: boolean;
  /** The snow stands still and is not drawn, as behind the app's lock */
  isPaused?: boolean;
  /** Once false, no more flakes come in, those in sight fall out, and `onEnd` follows once the last are gone */
  isFalling: boolean;
  /** Snow that begins falls in at the top, as the user's phrase brings it, rather than showing already falling */
  shouldFallIn: boolean;
  onEnd: NoneToVoidFunction;
}

// The flakes move a few pixels between frames, so the snow is drawn 30 times a second at most, and the backdrops over
// it are not redrawn at the display's full rate while the chat is still
const FRAME_INTERVAL_MS = 1000 / 30 - EARLY_FRAME_MARGIN_MS;
// All the canvases of the snow are drawn at one pixel ratio, so the flakes' images suit each of them
const MAX_PIXEL_RATIO = 2;

/** Snow falling behind the chat's messages, over the whole chat, while the user has asked to "let it snow" */
function AgentSnowfall({
  layers, isActive, isPaused, isFalling, shouldFallIn, onEnd,
}: OwnProps) {
  const canvasRef = useRef<HTMLCanvasElement>();
  const snowfallRef = useRef<AgentSnowfallModel>();
  const snowfall = (snowfallRef.current ??= createAgentSnowfall());
  const layerRef = useRef<AgentSnowLayer>();
  const imagesRef = useRef<{ images: AgentSnowfallImages; isDark: boolean; pixelRatio: number }>();
  const wasFallingRef = useRef<boolean>();
  // A chat hidden under another screen is not laid out, and its snow is not drawn. One that slides away is drawn on
  // until it is gone.
  const [isLaidOut, setIsLaidOut] = useState(false);
  const isPageVisible = useIsPageVisible();
  const isInSight = isPageVisible && !isPaused;
  const isInSightRef = useStateRef(isInSight);
  const isShown = isActive && isInSight;

  const handleEnd = useLastCallback(onEnd);

  const draw = useLastCallback((time: number) => {
    const layer = layerRef.current;
    if (!layer) return;

    const isDark = getIsDarkTheme();
    const { pixelRatio } = layer;
    let rendered = imagesRef.current;
    if (!rendered || rendered.isDark !== isDark || rendered.pixelRatio !== pixelRatio) {
      rendered = { images: renderAgentSnowfallImages(isDark, pixelRatio), isDark, pixelRatio };
      imagesRef.current = rendered;
    }

    const { images } = rendered;
    snowfall.draw(layer, images, time);
    layers.mirrors.forEach((mirror) => snowfall.draw(mirror, images, time));
  });

  useEffect(() => {
    const canvas = canvasRef.current!;
    const context = canvas.getContext('2d');
    if (!context) return undefined;

    const layer = createAgentSnowLayer(canvas, context);
    layerRef.current = layer;

    // It runs in the measure phase, from the effect, the observer and the change of the pixel ratio. Every canvas is
    // measured before any is resized, in the same frame as the snow is laid out for them, so the snow is never drawn
    // stretched from the size it had.
    function fit() {
      const pixelRatio = getCappedPixelRatio(MAX_PIXEL_RATIO);
      const sourceRect = canvas.getBoundingClientRect();
      placeAgentSnowLayer(layer, sourceRect, sourceRect, pixelRatio);
      layers.mirrors.forEach((mirror) => (
        placeAgentSnowLayer(mirror, mirror.canvas.getBoundingClientRect(), sourceRect, pixelRatio)
      ));
      setIsLaidOut(layer.width > 0 && layer.height > 0);
      forceMutation(() => {
        resizeAgentSnowLayer(layer);
        layers.mirrors.forEach(resizeAgentSnowLayer);
        const time = getTime();
        snowfall.resize(layer.width, layer.height, time);
        snowfall.update(time);
        if (isInSightRef.current) draw(time);
      }, [canvas, ...Array.from(layers.mirrors, ({ canvas: mirrorCanvas }) => mirrorCanvas)]);
    }

    // One observer for every canvas, so that all of them are measured together as the chat resizes
    const resizeObserver = new ResizeObserver(fit);
    layers.resizeObserver = resizeObserver;
    resizeObserver.observe(canvas);
    layers.mirrors.forEach((mirror) => resizeObserver.observe(mirror.canvas));

    const stopWatchingPixelRatio = watchPixelRatio(fit);
    fit();

    return () => {
      resizeObserver.disconnect();
      stopWatchingPixelRatio();
      if (layers.resizeObserver === resizeObserver) layers.resizeObserver = undefined;
    };
  }, [draw, isInSightRef, layers, snowfall]);

  useEffect(() => {
    if (isFalling === wasFallingRef.current) return;
    if (isFalling && shouldFallIn && !isShown) return;

    wasFallingRef.current = isFalling;
    if (isFalling) {
      snowfall.start(getTime(), shouldFallIn);
    } else {
      snowfall.stop(getTime());
    }
    // The snow begins and stops with `isFalling`, as `shouldFallIn` tells at that moment
    // eslint-disable-next-line react-hooks-static-deps/exhaustive-deps
  }, [isFalling, isShown, snowfall]);

  useEffect(() => {
    if (!isLaidOut || !isInSight) return undefined;

    let frame: number | undefined;
    let lastFrameAt = 0;
    function tick(now: number) {
      frame = undefined;
      if (now - lastFrameAt >= FRAME_INTERVAL_MS) {
        lastFrameAt = now;
        const time = now / 1000;
        const isLeft = snowfall.update(time);
        draw(time);
        if (!isLeft) {
          handleEnd();
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);

    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
    // The frames go on again as the snow begins or stops, as they may have ended while there was none
  }, [draw, handleEnd, isFalling, isInSight, isLaidOut, isShown, snowfall]);

  return <canvas ref={canvasRef} className={styles.snowfall} aria-hidden />;
}

export default memo(AgentSnowfall);

function getTime() {
  return performance.now() / 1000;
}
