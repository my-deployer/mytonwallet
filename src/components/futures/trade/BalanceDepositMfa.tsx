import React, { memo } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type { PerpsTradeState } from '../../../global/types';

import useHistoryBack from '../../../hooks/useHistoryBack';
import useInterval from '../../../hooks/useInterval';
import useLang from '../../../hooks/useLang';

import MfaConfirm from '../../common/MfaConfirm';
import ModalHeader from '../../ui/ModalHeader';

interface OwnProps {
  isActive: boolean;
  trade: PerpsTradeState;
}

const MFA_STATUS_INTERVAL = 1000;

/** The deposit waits for the second factor in Telegram, and the trade ends once it is confirmed */
function BalanceDepositMfa({ isActive, trade }: OwnProps) {
  const { updatePerpsBalanceDepositMfaStatus, cancelPerpsTrade } = getActions();
  const lang = useLang();

  useHistoryBack({ isActive, onBack: cancelPerpsTrade });

  useInterval(updatePerpsBalanceDepositMfaStatus, isActive ? MFA_STATUS_INTERVAL : undefined);

  return (
    <>
      <ModalHeader title={lang('PerpsDeposit')} onClose={cancelPerpsTrade} />
      <MfaConfirm
        isActive={isActive}
        mfaRequestHash={trade.balanceDeposit?.mfaRequestHash}
        onClose={cancelPerpsTrade}
      />
    </>
  );
}

export default memo(BalanceDepositMfa);
