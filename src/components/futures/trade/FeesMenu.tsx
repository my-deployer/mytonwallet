import React, { memo } from '../../../lib/teact/teact';

import { MISSING_VALUE } from '../../../util/formatNumber';

import useLang from '../../../hooks/useLang';

import TradeHeaderMenu from '../../swap/TradeHeaderMenu';
import TradeMenuRow from '../../swap/TradeMenuRow';

import styles from './FeesMenu.module.scss';

interface OwnProps {
  /** The market price, for a form whose header doesn't show it */
  price?: string;
  fee?: string;
  fundingRate: string;
  /** Absent for an order that deposits nothing, which pays no Arbitrum gas */
  networkFee?: string;
  isEdit?: boolean;
  /** The button stands at the start of the header */
  isAtStart?: boolean;
}

/** The info button of the trade form together with the fees menu it opens */
function FeesMenu({
  price, fee, fundingRate, networkFee, isEdit, isAtStart,
}: OwnProps) {
  const lang = useLang();

  function renderContent() {
    return (
      <>
        {price !== undefined && (
          <TradeMenuRow title={lang('Current Price')} value={<bdi>{price}</bdi>} emptyValue={MISSING_VALUE} />
        )}
        <TradeMenuRow
          title={lang('Fee')}
          hint={lang('PerpsFeeEstimateHint')}
          value={fee && <bdi>{fee}</bdi>}
          emptyValue={MISSING_VALUE}
        />
        {networkFee !== undefined && (
          <TradeMenuRow
            title={lang('Network Fee')}
            hint={lang('$perps_network_fee_hint')}
            value={<bdi>{networkFee}</bdi>}
            emptyValue={MISSING_VALUE}
          />
        )}
        <TradeMenuRow
          title={lang('Funding Rate')}
          hint={lang('$perps_funding_rate_hint')}
          value={<bdi>{fundingRate}</bdi>}
          emptyValue={MISSING_VALUE}
        />
        <div className={styles.note}>
          {isEdit && <p className={styles.noteText}>{lang('$perps_edit_liquidation_hint')}</p>}
          <p className={styles.noteText}>{lang('$perps_position_size_hint')}</p>
        </div>
      </>
    );
  }

  return (
    <TradeHeaderMenu ariaLabel={lang('Details')} icon="icon-info" isAtStart={isAtStart}>
      {renderContent}
    </TradeHeaderMenu>
  );
}

export default memo(FeesMenu);
