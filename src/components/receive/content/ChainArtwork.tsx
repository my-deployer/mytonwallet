import React, { memo } from '../../../lib/teact/teact';

import type { ApiChain } from '../../../api/types';

import buildClassName from '../../../util/buildClassName';

import styles from './ChainArtwork.module.scss';

interface OwnProps {
  chain: ApiChain;
}

// The shapes come from `ReceiveHeaderArtwork.swift` on iOS, in its 402×360 box
const SHAPES = [
  { points: '0,-4.01 275.46,-4.01 223.46,176.63 0,225', className: styles.artworkShapeLight },
  { points: '155.48,-7.57 402,-7.57 402,160.61 203.03,208.51 127.45,176.05', className: styles.artworkShapeDeep },
  { points: '178.54,206.09 402,157.72 402,360 126.54,360', className: styles.artworkShapeBright },
  { points: '0,223.45 198.97,175.54 292.82,208.01 246.52,360.45 0,360.45', className: styles.artworkShapeDeep },
];

function ChainArtwork({ chain }: OwnProps) {
  function renderShapes() {
    return SHAPES.map(({ points, className }) => (
      <polygon points={points} className={className} />
    ));
  }

  return (
    <svg
      className={buildClassName(styles.artwork, styles[chain])}
      viewBox="-140 -140 682 640"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden
    >
      {/* A copy scaled around the middle fills the edges, so the blur has no transparency to take in there */}
      <g transform="translate(201 180) scale(1.7778) translate(-201 -180)">{renderShapes()}</g>
      {renderShapes()}
    </svg>
  );
}

export default memo(ChainArtwork);
