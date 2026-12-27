import React, { memo, useEffect } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { PerpsCurrency, Theme } from '../../../global/types';

import { DEFAULT_PRICE_CURRENCY } from '../../../config';
import { Big } from '../../../lib/big.js';
import { isPerpsNumber } from '../../../global/helpers/perps';
import { selectPerpsPositionsTitle } from '../../../global/selectors';
import buildClassName from '../../../util/buildClassName';
import { formatPercent } from '../../../util/formatNumber';
import {
  formatPerpsReturnPercent,
  formatPerpsShownPnl,
  formatPerpsSignedMoney,
  getPerpsEquityParts,
  getPerpsShownPnl,
  getPerpsValueTone,
} from '../helpers/formatPerps';

import useAppTheme from '../../../hooks/useAppTheme';
import useCardController from '../../../hooks/useCardController';
import useFlag from '../../../hooks/useFlag';
import useIsMotionDisabled from '../../../hooks/useIsMotionDisabled';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';
import useTimeout from '../../../hooks/useTimeout';

import PrivacyDust from '../../common/PrivacyDust';
import AnimatedCounter from '../../ui/AnimatedCounter';
import { REVEAL_AUTO_HIDE_DELAY } from '../../ui/SensitiveData';
import Skeleton from '../../ui/Skeleton';

import styles from './PositionListSummary.module.scss';

interface OwnProps {
  /** Replaces the Futures positions title */
  title?: string;
  /** Absent while the first snapshot has not loaded */
  totalEquity?: string;
  totalPnl?: string;
  totalReturnOnEquity?: string;
  /** The currency the dollar totals show in. Without it they stay in dollars. */
  currency?: PerpsCurrency;
  /** The profit or loss as the total shown less what it invests, as a position shows its own, so the two add up */
  isPnlShownDifference?: boolean;
  /** Some books did not load, so the totals would understate the account */
  isIncomplete?: boolean;
  /** The first snapshot is on its way, so the total is a placeholder of its height */
  isLoading?: boolean;
}

interface StateProps {
  titleKey: string;
  isSensitiveDataHidden?: true;
  theme: Theme;
  animationLevel: number;
}

const DOLLARS: PerpsCurrency = { code: DEFAULT_PRICE_CURRENCY, rate: '1' };

function PositionListSummary({
  titleKey,
  totalEquity,
  totalPnl,
  totalReturnOnEquity,
  currency = DOLLARS,
  isPnlShownDifference,
  isIncomplete,
  isLoading,
  isSensitiveDataHidden,
  theme,
  animationLevel,
}: OwnProps & StateProps) {
  const { setIsSensitiveDataHidden } = getActions();
  const lang = useLang();
  const appTheme = useAppTheme(theme);
  const { cardRef, controller } = useCardController();
  const isMotionDisabled = useIsMotionDisabled(animationLevel);
  const [isRevealed, reveal, conceal] = useFlag();
  const isHidden = Boolean(isSensitiveDataHidden) && !isRevealed;
  const { prefix, wholePart, fractionPart, suffix } = getPerpsEquityParts(totalEquity, currency);
  const pnlPercent = isPnlShownDifference
    ? formatPerpsReturnPercent(totalReturnOnEquity)
    : formatPositionReturn(totalReturnOnEquity);
  // As on iOS, an account with open positions shows its profit and loss even when it is zero
  const isPnlShown = !isIncomplete && totalPnl !== undefined && totalEquity !== undefined && !Big(totalEquity).eq(0);
  const shownPnl = isPnlShownDifference && totalPnl !== undefined && totalEquity !== undefined
    ? getPerpsShownPnl(totalEquity, Big(totalEquity).minus(totalPnl).toFixed(), currency)
    : undefined;
  const pnlTone = getPerpsValueTone(shownPnl ?? totalPnl);
  // A hidden amount must not show by its color whether it is a profit or a loss
  const changeTone = isHidden ? 'neutral' : pnlTone ?? 'neutral';
  const pnlText = shownPnl !== undefined
    ? formatPerpsShownPnl(shownPnl, currency)
    : formatPerpsSignedMoney(totalPnl, currency);

  useTimeout(conceal, isRevealed ? REVEAL_AUTO_HIDE_DELAY : undefined);

  useEffect(() => {
    if (!isSensitiveDataHidden) conceal();
  }, [isSensitiveDataHidden]);

  const handleTotalClick = useLastCallback(() => {
    if (!isSensitiveDataHidden) {
      setIsSensitiveDataHidden({ isHidden: true });
    } else if (isRevealed) {
      conceal();
    } else {
      reveal();
    }
  });

  function renderTotal() {
    if (isLoading) return <Skeleton className={styles.amountSkeleton} />;

    if (isIncomplete) return <p className={styles.incomplete}>{lang('PerpsIncompleteData')}</p>;

    return (
      <button
        type="button"
        className={styles.toggleTotal}
        aria-label={isHidden ? lang('Tap to reveal') : undefined}
        onClick={handleTotalClick}
      >
        <PrivacyDust
          isBalance
          isHidden={isHidden}
          isDisabled={isMotionDisabled}
          controller={controller}
          revision={appTheme}
          className={styles.total}
        >
          <span className={buildClassName(styles.amount, 'rounded-font')}>
            {prefix && <span className={styles.currency}>{prefix}</span>}
            <AnimatedCounter text={wholePart} />
            {fractionPart && (
              <span className={styles.fraction}>
                <AnimatedCounter text={`.${fractionPart}`} />
              </span>
            )}
            {/* A symbol that the currency writes after the amount, as "₽" or "BTC", follows it in the size of the
                fraction, as on the wallet card */}
            {suffix && <span className={styles.fraction}>&thinsp;{suffix}</span>}
          </span>
        </PrivacyDust>
      </button>
    );
  }

  return (
    <section ref={cardRef} className={styles.root}>
      <h2 className={styles.title}>{lang(titleKey)}</h2>
      {renderTotal()}
      {isPnlShown && (
        <PrivacyDust
          isHidden={isHidden}
          isDisabled={isMotionDisabled}
          controller={controller}
          revision={`${appTheme}:${changeTone}`}
          onClick={isSensitiveDataHidden ? handleTotalClick : undefined}
        >
          <div className={buildClassName(styles.change, styles[changeTone])}>
            <AnimatedCounter text={pnlText} />
            {pnlPercent !== undefined && ' · '}
            {pnlPercent !== undefined && <AnimatedCounter text={pnlPercent} />}
          </div>
        </PrivacyDust>
      )}
    </section>
  );
}

function formatPositionReturn(ratio?: string) {
  return isPerpsNumber(ratio) ? formatPercent(Number(Big(ratio).abs().times(100))) : undefined;
}

export default memo(withGlobal<OwnProps>((global, { title }): StateProps => {
  return {
    titleKey: title ?? selectPerpsPositionsTitle(global),
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
    theme: global.settings.theme,
    animationLevel: global.settings.animationLevel,
  };
})(PositionListSummary));
