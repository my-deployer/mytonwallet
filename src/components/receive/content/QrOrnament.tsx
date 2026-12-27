import React, { memo } from '../../../lib/teact/teact';

import type { ApiChain } from '../../../api/types';

import buildClassName from '../../../util/buildClassName';
import buildStyle from '../../../util/buildStyle';

import styles from './QrOrnament.module.scss';

interface OwnProps {
  chain: ApiChain;
}

// The icons come from `ReceiveHeaderArtwork.swift` on iOS, in its 356×160 box around the QR code,
// at 0.8 of their iOS size, as the QR code here is 11rem wide against 220 points
const ICON_SCALE = 0.8;
const ICONS = [
  { x: 32, y: 68, size: 24, opacity: 0.25 },
  { x: 36, y: 108, size: 20, opacity: 0.2 },
  { x: 36, y: 32, size: 20, opacity: 0.2 },
  { x: 0, y: 70, size: 20, opacity: 0.2 },
  { x: 40, y: 0, size: 16, opacity: 0.15 },
  { x: 40, y: 144, size: 16, opacity: 0.15 },
  { x: 300, y: 68, size: 24, opacity: 0.25 },
  { x: 300, y: 108, size: 20, opacity: 0.2 },
  { x: 300, y: 32, size: 20, opacity: 0.2 },
  { x: 300, y: 0, size: 16, opacity: 0.15 },
  { x: 300, y: 144, size: 16, opacity: 0.15 },
  { x: 4, y: 104, size: 16, opacity: 0.15 },
  { x: 8, y: 134, size: 12, opacity: 0.1 },
  { x: 8, y: 14, size: 12, opacity: 0.1 },
  { x: 4, y: 40, size: 16, opacity: 0.15 },
  { x: 336, y: 70, size: 20, opacity: 0.2 },
  { x: 336, y: 104, size: 16, opacity: 0.15 },
  { x: 336, y: 134, size: 12, opacity: 0.1 },
  { x: 336, y: 14, size: 12, opacity: 0.1 },
  { x: 336, y: 40, size: 16, opacity: 0.15 },
];

function QrOrnament({ chain }: OwnProps) {
  return (
    <div className={styles.ornament} aria-hidden>
      {ICONS.map(({ x, y, size, opacity }) => (
        <i
          className={buildClassName(styles.ornamentIcon, `icon-chain-${chain}`)}
          style={buildStyle(
            `inset-inline-start: ${convertIosPointsToRem(x)}`,
            `top: ${convertIosPointsToRem(y)}`,
            `--icon-size: ${convertIosPointsToRem(size)}`,
            `opacity: ${opacity}`,
          )}
        />
      ))}
    </div>
  );
}

export default memo(QrOrnament);

function convertIosPointsToRem(iosPoints: number) {
  return `${Math.round(iosPoints * ICON_SCALE) / 16}rem`;
}
