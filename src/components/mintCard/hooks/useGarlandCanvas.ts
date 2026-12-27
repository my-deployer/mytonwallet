import type { ElementRef } from '../../../lib/teact/teact';
import { useEffect, useRef } from '../../../lib/teact/teact';

import type { GarlandView } from '../helpers/GarlandRenderer';
import type GarlandSimulation from '../helpers/GarlandSimulation';

import { requestMutation } from '../../../lib/fasterdom/fasterdom';
import { preloadImage } from '../../../util/preloadImage';
import {
  createGarlandLensFilter, getGarlandLensTransform, getLensBulb, isGarlandLensSupported,
} from '../helpers/garlandLens';

import useFlag from '../../../hooks/useFlag';
import useLastCallback from '../../../hooks/useLastCallback';
import useUniqueId from '../../../hooks/useUniqueId';

import GarlandRenderer, { BULB_BOX, CANVAS_HEIGHT, CANVAS_WIDTH } from '../helpers/GarlandRenderer';
import { GARLAND_CARD_WIDTH } from '../helpers/GarlandSimulation';

import atlasUrl from '../../../assets/cards/new-year-garland.webp';

interface OwnProps {
  rootRef: ElementRef<HTMLDivElement>;
  canvasRef: ElementRef<HTMLCanvasElement>;
  lightCanvasRef: ElementRef<HTMLCanvasElement>;
  lensRef: ElementRef<HTMLDivElement>;
  simulation: GarlandSimulation;
  isLightCard?: boolean;
  hasLens: boolean;
}

type GarlandLensFilter = ReturnType<typeof createGarlandLensFilter>;

const MAX_PIXEL_RATIO = 3;
const MAX_LIGHT_PIXEL_RATIO = 2;

let atlasPromise: Promise<HTMLImageElement | undefined> | undefined;

export default function useGarlandCanvas({
  rootRef, canvasRef, lightCanvasRef, lensRef, simulation, isLightCard, hasLens,
}: OwnProps) {
  const lensFilterId = useUniqueId('garland-lens-');
  const [isReady, markReady] = useFlag();
  const viewRef = useRef<GarlandView>({ tiltX: 0, tiltY: 0 });
  const drawRef = useRef<NoneToVoidFunction>();
  const draw = useLastCallback(() => drawRef.current?.());

  useEffect(() => {
    const root = rootRef.current!;
    const canvas = canvasRef.current!;
    const lightCanvas = lightCanvasRef.current!;
    const lens = lensRef.current!;
    const context = canvas.getContext('2d');
    const lightContext = lightCanvas.getContext('2d');
    if (!context || !lightContext) return undefined;

    const view = viewRef.current;
    const renderer = new GarlandRenderer(context, lightContext);
    const lensFilter = isGarlandLensSupported() ? createGarlandLensFilter(lensFilterId) : undefined;
    let isActive = true;
    let atlas: HTMLImageElement | undefined;
    let scale = 0;
    let lightScale = 0;
    let unit = 0;
    let isLensShown = false;

    if (lensFilter) {
      requestMutation(() => {
        root.append(lensFilter.svg);
        lens.style.backdropFilter = `url(#${lensFilterId})`;
      });
    }

    function drawFrame() {
      if (!atlas || !scale) return;

      renderer.draw(atlas, simulation, view, scale, lightScale);
      if (lensFilter) updateLens();
    }

    function updateLens() {
      const bulb = view.hasLens ? getLensBulb(simulation) : -1;
      if (bulb < 0) {
        if (isLensShown) {
          isLensShown = false;
          lens.style.opacity = '0';
        }

        return;
      }

      isLensShown = true;
      lens.style.transform = getGarlandLensTransform(renderer.getBulbMatrix(bulb), unit);
      lens.style.opacity = String(simulation.lift[bulb]);
    }

    void loadAtlas().then((image) => {
      if (!image || !isActive) return;

      simulation.settle();
      atlas = image;
      markReady();
      requestMutation(drawFrame);
    });

    const resizeObserver = new ResizeObserver(([entry]) => {
      const { width } = entry.contentRect;
      const pixelRatio = window.devicePixelRatio || 1;
      const canvasWidth = width * CANVAS_WIDTH / GARLAND_CARD_WIDTH;
      const pixelWidth = Math.round(canvasWidth * Math.min(pixelRatio, MAX_PIXEL_RATIO));
      const lightPixelWidth = Math.round(canvasWidth * Math.min(pixelRatio, MAX_LIGHT_PIXEL_RATIO));
      requestMutation(() => {
        resizeCanvas(canvas, pixelWidth);
        resizeCanvas(lightCanvas, lightPixelWidth);
        scale = pixelWidth / CANVAS_WIDTH;
        lightScale = lightPixelWidth / CANVAS_WIDTH;
        unit = width / GARLAND_CARD_WIDTH;

        if (lensFilter) {
          lensFilter.resize(unit);
          lens.style.width = `${BULB_BOX.width * unit}px`;
          lens.style.height = `${BULB_BOX.height * unit}px`;
        }

        drawFrame();
      });
    });
    resizeObserver.observe(root);
    drawRef.current = drawFrame;

    return () => {
      isActive = false;
      drawRef.current = undefined;
      resizeObserver.disconnect();
      if (lensFilter) removeLens(lens, lensFilter);
    };
  }, [canvasRef, lensFilterId, lensRef, lightCanvasRef, markReady, rootRef, simulation]);

  useEffect(() => {
    const view = viewRef.current;
    view.isLightCard = isLightCard;
    view.hasLens = hasLens;
    requestMutation(draw);
  }, [draw, hasLens, isLightCard]);

  return { view: viewRef.current, draw, isReady };
}

function loadAtlas() {
  atlasPromise ??= preloadImage(atlasUrl).catch(() => {
    atlasPromise = undefined;
    return undefined;
  });

  return atlasPromise;
}

function resizeCanvas(canvas: HTMLCanvasElement, width: number) {
  canvas.width = width;
  canvas.height = Math.round(width * CANVAS_HEIGHT / CANVAS_WIDTH);
}

function removeLens(lens: HTMLDivElement, lensFilter: GarlandLensFilter) {
  requestMutation(() => {
    lensFilter.svg.remove();
    lens.style.removeProperty('backdrop-filter');
    lens.style.removeProperty('opacity');
  });
}
