import React, { memo, useMemo } from '../../lib/teact/teact';

import type { MarketToken } from './helpers/buildMarketSections';

import buildClassName from '../../util/buildClassName';
import buildStyle from '../../util/buildStyle';
import { getLabLightness, hex2rgb, type RGBColor } from '../../util/colors';
import getTestId from '../../util/getTestId';

import useLastCallback from '../../hooks/useLastCallback';

import TokenIcon from '../common/TokenIcon';
import Sparkline from './Sparkline';
import TokenChange from './TokenChange';

import styles from './Market.module.scss';

// Lightness bounds for the line against the tinted card surfaces, on the 0–100 Lab scale
const MAX_LIGHT_THEME_LIGHTNESS = 52;
const MIN_DARK_THEME_LIGHTNESS = 56;
const MIX_STEP_PERCENT = 5;
const DEFAULT_TINT = '#2C92F0';

interface OwnProps {
  token: MarketToken;
  isStale?: boolean;
  onClick: (tokenId: string) => void;
}

function MoverCard({ token, isStale, onClick }: OwnProps) {
  const { tokenId, token: apiToken, name, priceText, change, sparkline, tintColor, withChainIcon } = token;

  const handleClick = useLastCallback(() => {
    onClick(tokenId);
  });

  const style = useMemo(() => {
    const tint = hex2rgb(tintColor || DEFAULT_TINT);
    return buildStyle(
      `--market-tint-rgb: ${tint.join(' ')}`,
      `--sparkline-light: ${getSparklineColor(tint, false)}`,
      `--sparkline-dark: ${getSparklineColor(tint, true)}`,
    );
  }, [tintColor]);

  return (
    <button
      type="button"
      className={buildClassName(styles.card, styles.moverCard)}
      style={style}
      data-testid={getTestId('market_mover')}
      onClick={handleClick}
    >
      {sparkline && (
        <Sparkline points={sparkline} className={buildClassName(styles.dimmable, isStale && styles.stale)} />
      )}
      <TokenIcon token={apiToken} withChainIcon={withChainIcon} iconClassName={styles.moverIcon} />
      <span className={styles.moverName}>{name}</span>
      <span className={buildClassName(styles.moverPrice, styles.dimmable, isStale && styles.stale)}>
        {priceText}
        <TokenChange change={change} />
      </span>
    </button>
  );
}

export default memo(MoverCard);

function getSparklineColor(tint: RGBColor, isDark: boolean) {
  // Mix towards white or black only as far as the theme requires, keeping the card tint intact
  const target = isDark ? 255 : 0;
  let color = tint;
  for (let percent = MIX_STEP_PERCENT; percent <= 100; percent += MIX_STEP_PERCENT) {
    const lightness = getLabLightness(color);
    if (isDark ? lightness >= MIN_DARK_THEME_LIGHTNESS : lightness <= MAX_LIGHT_THEME_LIGHTNESS) break;

    color = tint.map((channel) => Math.round(channel + (target - channel) * percent / 100)) as RGBColor;
  }
  return `rgb(${color.join(' ')})`;
}
