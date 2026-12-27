import React, { memo, useEffect, useRef } from '../../lib/teact/teact';

import type { AgentSnowfallLayers } from './helpers/agentSnowfallLayers';

import buildClassName from '../../util/buildClassName';
import { createAgentSnowLayer } from './helpers/agentSnowfallLayers';

import styles from './AgentSnowfall.module.scss';

interface OwnProps {
  layers: AgentSnowfallLayers;
  /** The composer's backdrop fades in from its top, and the flakes over it fade in with it */
  isComposerBackdrop?: boolean;
}

/**
 * The snow again over a backdrop at the top or the bottom of the chat, which would veil it, under what stands on the
 * backdrop: it lies in the backdrop's element, at the bottom of its stacking context. `AgentSnowfall` sizes and draws
 * it along with its own canvas.
 */
function AgentSnowMirror({ layers, isComposerBackdrop }: OwnProps) {
  const canvasRef = useRef<HTMLCanvasElement>();

  useEffect(() => {
    const canvas = canvasRef.current!;
    const context = canvas.getContext('2d');
    if (!context) return undefined;

    const mirror = createAgentSnowLayer(canvas, context);
    layers.mirrors.add(mirror);
    layers.resizeObserver?.observe(canvas);

    return () => {
      layers.mirrors.delete(mirror);
      layers.resizeObserver?.unobserve(canvas);
    };
  }, [layers]);

  return (
    <canvas
      ref={canvasRef}
      className={buildClassName(styles.mirror, isComposerBackdrop && styles.composerMirror)}
      aria-hidden
    />
  );
}

export default memo(AgentSnowMirror);
