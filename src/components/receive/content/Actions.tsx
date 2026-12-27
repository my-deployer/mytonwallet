import React, { memo } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type { ApiChain } from '../../../api/types';

import buildClassName from '../../../util/buildClassName';
import { getChainConfig } from '../../../util/chain';
import getTestId from '../../../util/getTestId';
import { getNativeToken } from '../../../util/tokens';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

import styles from './Actions.module.scss';

interface OwnProps {
  chain: ApiChain;
  isActive?: boolean;
  isSwapAllowed: boolean;
  isOnRampAllowed: boolean;
  onClose?: NoneToVoidFunction;
}

function Actions({
  chain,
  isActive,
  isSwapAllowed,
  isOnRampAllowed,
  onClose,
}: OwnProps) {
  const {
    startSwap,
    openOnRampWidgetModal,
    openInvoiceModal,
    closeReceiveModal,
  } = getActions();

  const lang = useLang();

  const isDepositLinkSupported = Boolean(getChainConfig(chain).formatTransferUrl);
  const shouldRender = Boolean(isSwapAllowed || isOnRampAllowed || isDepositLinkSupported);

  const handleBuyFiat = useLastCallback(() => {
    openOnRampWidgetModal({ chain });
    onClose?.();
  });

  const handleSwapClick = useLastCallback(() => {
    startSwap({ tokenOutId: getNativeToken(chain).tokenId });
    onClose?.();
  });

  const handleReceiveClick = useLastCallback(() => {
    closeReceiveModal();
    openInvoiceModal({ tokenId: getNativeToken(chain).tokenId });
    onClose?.();
  });

  if (!shouldRender) {
    return undefined;
  }

  return (
    <div className={styles.actionButtons}>
      {isOnRampAllowed && (
        <div
          className={styles.actionButton}
          data-testid={isActive ? getTestId('receive_buy_card') : undefined}
          onClick={handleBuyFiat}
        >
          <i className={buildClassName(styles.actionIcon, 'icon-card')} aria-hidden />
          {lang('Buy with Card')}
          <i className={buildClassName(styles.iconChevronRight, 'icon-chevron-right')} aria-hidden />
        </div>
      )}
      {isSwapAllowed && (
        <div
          className={styles.actionButton}
          data-testid={isActive ? getTestId('receive_buy_crypto') : undefined}
          onClick={handleSwapClick}
        >
          <i className={buildClassName(styles.actionIcon, 'icon-crypto')} aria-hidden />
          {lang('Buy with Crypto')}
          <i className={buildClassName(styles.iconChevronRight, 'icon-chevron-right')} aria-hidden />
        </div>
      )}
      {isDepositLinkSupported && (
        <div
          className={styles.actionButton}
          data-testid={isActive ? getTestId('receive_deposit_link') : undefined}
          onClick={handleReceiveClick}
        >
          <i className={buildClassName(styles.actionIcon, 'icon-link')} aria-hidden />
          {lang('Create Deposit Link')}
          <i className={buildClassName(styles.iconChevronRight, 'icon-chevron-right')} aria-hidden />
        </div>
      )}
    </div>
  );
}

export default memo(Actions);
