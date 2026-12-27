import type { AgentSnowfallTarget } from './agentSnowfall';

/** The canvases over the backdrops of the header and the composer, which the snow is drawn on along with its own */
export interface AgentSnowfallLayers {
  mirrors: Set<AgentSnowLayer>;
  /** Watches the sizes of all the canvases at once, while the snow's own canvas is in the document */
  resizeObserver?: ResizeObserver;
}

/** A canvas of the snow, and where it stands against the snow's own canvas */
export interface AgentSnowLayer extends AgentSnowfallTarget {
  canvas: HTMLCanvasElement;
}

export function createAgentSnowfallLayers(): AgentSnowfallLayers {
  return { mirrors: new Set() };
}

export function createAgentSnowLayer(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D): AgentSnowLayer {
  return {
    canvas, context, offsetX: 0, offsetY: 0, width: 0, height: 0, pixelRatio: 1,
  };
}

/** Places the layer, whose canvas is at `rect`, against `sourceRect`, the snow's own canvas */
export function placeAgentSnowLayer(layer: AgentSnowLayer, rect: DOMRect, sourceRect: DOMRect, pixelRatio: number) {
  layer.offsetX = rect.left - sourceRect.left;
  layer.offsetY = rect.top - sourceRect.top;
  layer.width = rect.width;
  layer.height = rect.height;
  layer.pixelRatio = pixelRatio;
}

/**
 * Gives the layer's canvas the size `placeAgentSnowLayer` gave the layer, if it has another, as a new size clears
 * the canvas. It runs in the mutation phase.
 */
export function resizeAgentSnowLayer({
  canvas, width, height, pixelRatio,
}: AgentSnowLayer) {
  const canvasWidth = Math.max(1, Math.ceil(width * pixelRatio));
  const canvasHeight = Math.max(1, Math.ceil(height * pixelRatio));
  if (canvas.width !== canvasWidth) canvas.width = canvasWidth;
  if (canvas.height !== canvasHeight) canvas.height = canvasHeight;
}
