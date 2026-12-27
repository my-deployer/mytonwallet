import React, { memo } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type { PerpsTradeState } from '../../../global/types';

import { ARBITRUM_USDC_MAINNET } from '../../../config';
import buildClassName from '../../../util/buildClassName';
import { getChainTitle } from '../../../util/chain';
import { formatCurrencyExact, MISSING_VALUE } from '../../../util/formatNumber';
import { formatBalanceDepositCredit, formatBalanceDepositNetworkFee } from '../helpers/balanceDeposit';

import useHistoryBack from '../../../hooks/useHistoryBack';
import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import Button from '../../ui/Button';
import InteractiveTextField from '../../ui/InteractiveTextField';
import ModalFooter from '../../ui/ModalFooter';
import ModalHeader from '../../ui/ModalHeader';
import WarningMessage from '../../ui/WarningMessage';
import DetailRow from '../DetailRow';
import TradeSummary from './TradeSummary';

import modalStyles from '../../ui/Modal.module.scss';
import styles from './TradeModal.module.scss';

interface OwnProps {
  isActive: boolean;
  trade: PerpsTradeState;
}

function BalanceDepositReview({ isActive, trade }: OwnProps) {
  const { confirmPerpsBalanceDeposit, setPerpsTradeStep, cancelPerpsTrade } = getActions();
  const lang = useLang();
  const handleBack = useLastCallback(() => setPerpsTradeStep({ step: 'balanceDeposit' }));
  useHistoryBack({ isActive, onBack: handleBack });

  const { isPreparing, reviewNotice } = trade;
  const quote = trade.balanceDeposit!.quote!;
  const { source, depositAddress, depositMemo, bridgeFee } = quote;

  return (
    <>
      <ModalHeader title={lang('PerpsDeposit')} onBackButtonClick={handleBack} onClose={cancelPerpsTrade} />
      <div className={buildClassName(modalStyles.transitionContent, styles.content)}>
        <TradeSummary
          token={ARBITRUM_USDC_MAINNET}
          amount={quote.receiveAmount}
          formatAmount={formatBalanceDepositCredit}
          caption={lang('You Receive')}
        />
        {reviewNotice && <WarningMessage>{lang(reviewNotice)}</WarningMessage>}
        <div className={styles.card}>
          <DetailRow label={lang('You Pay')} value={formatCurrencyExact(source.amount, source.symbol)} />
          {bridgeFee && <DetailRow label={lang('PerpsBridgeFee')} value={formatCurrencyExact(bridgeFee, 'USDC')} />}
          <DetailRow label={lang('Network Fee')} value={formatBalanceDepositNetworkFee(lang, quote) ?? MISSING_VALUE} />
          <DetailRow
            label={lang('PerpsBalance')}
            valueClassName={styles.depositTextValue}
            value={
              <InteractiveTextField chain="hyperliquid" address={quote.address} className={styles.depositAddress} />
            }
          />
        </div>
        {depositAddress && (
          <div className={styles.card}>
            <DetailRow label={lang('Network')} value={getChainTitle(source.chain)} />
            {source.tokenAddress && (
              <DetailRow
                label={lang('Contract Address')}
                valueClassName={styles.depositTextValue}
                value={(
                  <InteractiveTextField
                    chain={source.chain}
                    address={source.tokenAddress}
                    className={styles.depositAddress}
                  />
                )}
              />
            )}
            <DetailRow
              label={lang('Receiving Address')}
              valueClassName={styles.depositTextValue}
              value={(
                <InteractiveTextField
                  chain={source.chain}
                  address={depositAddress}
                  className={styles.depositAddress}
                />
              )}
            />
            {depositMemo && (
              <DetailRow label={lang('Memo')} value={depositMemo} valueClassName={styles.depositTextValue} />
            )}
          </div>
        )}
        <ModalFooter>
          <Button
            isPrimary
            isLoading={isPreparing}
            isDisabled={isPreparing}
            className={modalStyles.buttonFullWidth}
            onClick={confirmPerpsBalanceDeposit}
          >
            {lang('Confirm')}
          </Button>
        </ModalFooter>
      </div>
    </>
  );
}

export default memo(BalanceDepositReview);
