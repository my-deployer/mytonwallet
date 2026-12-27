import React, { memo, useMemo } from '../../../lib/teact/teact';

import type { ApiPerpsAccountPosition, ApiPerpsMarketAsset } from '../../../api/types';
import type { PerpsCurrency } from '../../../global/types';

import buildClassName from '../../../util/buildClassName';
import { toNativeDigits } from '../../../util/nativeDigits';
import { buildPerpsToken } from '../helpers/buildPerpsSections';
import {
  formatPerpsMoney,
  formatPerpsReturnPercent,
  formatPerpsShownPnl,
  getPerpsShownPnl,
  getPerpsValueTone,
  getSideLabel,
} from '../helpers/formatPerps';
import { PERPS_ROW_AMOUNT_MASK, PERPS_ROW_PNL_MASK } from '../helpers/sensitiveDataMasks';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import TokenIcon from '../../common/TokenIcon';
import AnimatedCounter from '../../ui/AnimatedCounter';
import SensitiveData from '../../ui/SensitiveData';

import futuresStyles from '../Futures.module.scss';
import styles from './PositionRow.module.scss';

interface OwnProps {
  position: ApiPerpsAccountPosition;
  /** Absent until the catalogue loads, so the row falls back to the wire name and a letter icon */
  asset?: ApiPerpsMarketAsset;
  currency: PerpsCurrency;
  isSensitiveDataHidden?: true;
  isStale?: boolean;
  isAtRisk: boolean;
  onClick: (assetId: string) => void;
}

function PositionRow({
  position, asset, currency, isSensitiveDataHidden, isStale, isAtRisk, onClick,
}: OwnProps) {
  const lang = useLang();

  const { assetId, side, raw } = position;
  const token = useMemo(
    () => buildPerpsToken(asset ?? { id: assetId, symbol: raw.coin, chain: 'hyperliquid' }),
    [asset, assetId, raw.coin],
  );
  const pnlPercent = formatPerpsReturnPercent(position.returnOnEquity);
  // As the value less Invested, as on the position's screen
  const pnl = getPerpsShownPnl(position.equity, position.collateral, currency);
  const pnlTone = getPerpsValueTone(pnl);

  const handleClick = useLastCallback(() => {
    onClick(assetId);
  });

  return (
    <button type="button" className={styles.root} onClick={handleClick}>
      <TokenIcon token={token} size="large" />
      <span className={styles.primary}>
        <span className={styles.name}>{token.name}</span>
        <span className={styles.subtitle}>
          {lang('$perps_direction_leverage', {
            direction: getSideLabel(lang, side), leverage: toNativeDigits(String(raw.leverage.value)),
          })}
        </span>
      </span>
      <span className={buildClassName(styles.secondary, futuresStyles.dimmable, isStale && futuresStyles.stale)}>
        <SensitiveData
          isActive={isSensitiveDataHidden}
          {...PERPS_ROW_AMOUNT_MASK}
          seed={assetId}
          align="right"
          className={styles.value}
        >
          {/* As the position's screen shows it, so the value reads the same in the list and on the position */}
          <AnimatedCounter text={formatPerpsMoney(position.equity, currency)} />
        </SensitiveData>
        <span className={styles.pnlRow}>
          {isAtRisk && (
            <i
              className={buildClassName(styles.warning, 'icon-exclamation')}
              aria-label={lang('Liquidation Risk')}
              role="img"
            />
          )}
          <SensitiveData
            isActive={isSensitiveDataHidden}
            {...PERPS_ROW_PNL_MASK}
            seed={assetId}
            align="right"
            className={buildClassName(
              styles.pnl,
              pnlTone === 'positive' && styles.pnlPositive,
              pnlTone === 'negative' && styles.pnlNegative,
            )}
          >
            <AnimatedCounter text={formatPerpsShownPnl(pnl, currency)} />
            {pnlPercent !== undefined && ' · '}
            {pnlPercent !== undefined && <AnimatedCounter text={pnlPercent} />}
          </SensitiveData>
        </span>
      </span>
    </button>
  );
}

export default memo(PositionRow);
