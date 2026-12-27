import React, { type ElementRef, memo } from '../../../lib/teact/teact';
import { getActions } from '../../../global';

import type { ApiChain } from '../../../api/types';

import renderText from '../../../global/helpers/renderText';
import buildClassName from '../../../util/buildClassName';
import { getChainConfig, getChainTitle, isUtxoChain } from '../../../util/chain';
import getTestId from '../../../util/getTestId';

import useLang from '../../../hooks/useLang';
import useQrCode from '../../../hooks/useQrCode';

import { InteractiveTextFieldView } from '../../ui/InteractiveTextField';
import WarningMessage from '../../ui/WarningMessage';
import Actions from './Actions';
import QrOrnament from './QrOrnament';

import commonStyles from '../Common.module.scss';
import styles from './Address.module.scss';
import sideStyles from './QrSide.module.scss';

interface OwnProps {
  isTestnet?: boolean;
  selectedExplorerId?: string;
  isSwapAllowed: boolean;
  isOnRampAllowed: boolean;
  chain: ApiChain;
  qrItemRef: ElementRef<HTMLDivElement>;
  isActive?: boolean;
  isQrShown: boolean;
  isLedger?: boolean;
  isViewMode?: boolean;
  address: string;
  hasQrArrows: boolean;
  onClose?: NoneToVoidFunction;
}

function Address({
  chain,
  qrItemRef,
  isActive,
  isQrShown,
  isLedger,
  isViewMode,
  address,
  hasQrArrows,
  isTestnet,
  selectedExplorerId,
  isSwapAllowed,
  isOnRampAllowed,
  onClose,
}: OwnProps) {
  const { verifyHardwareAddress } = getActions();

  const lang = useLang();
  const chainTitle = getChainTitle(chain);
  const { qrCodeRef } = useQrCode({
    address,
    chain,
    isActive: isQrShown,
    preferUrl: true,
  });

  const handleVerify = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    e.stopPropagation();

    verifyHardwareAddress({ chain });
  };

  return (
    <div data-testid={isActive ? getTestId('receive_address') : undefined}>
      <div className={styles.qrStage} data-qr-stage>
        <div ref={qrItemRef} className={styles.qrItem} data-qr-item>
          <QrOrnament chain={chain} />
          <div className={styles.qrCode} ref={qrCodeRef} />
        </div>
        {hasQrArrows && (
          <>
            <div className={buildClassName(sideStyles.qrSide, sideStyles.qrSideLeft)} data-qr-side="left" />
            <div className={buildClassName(sideStyles.qrSide, sideStyles.qrSideRight)} data-qr-side="right" />
          </>
        )}
      </div>

      <p
        className={buildClassName(commonStyles.fieldLabel, styles.addressLabel)}
        data-testid={isActive ? getTestId('receive_address_title') : undefined}
      >
        {lang(isViewMode ? '%blockchain% Address' : 'My %blockchain% Address', { blockchain: chainTitle })}
      </p>

      <InteractiveTextFieldView
        isTestnet={isTestnet}
        selectedExplorerId={selectedExplorerId}
        chain={chain}
        address={address}
        className={styles.addressWrapper}
        copyNotification={lang('%chain% Address Copied', { chain: chainTitle }) as string}
        noSavedAddress
        noDimming
      />

      <div className={styles.sendOnlyWarning}>
        {lang(isUtxoChain(chain) ? '$send_only_chain_no_tokens' : '$send_only_chain', {
          symbol: getChainConfig(chain).nativeToken.symbol,
          chain: chainTitle,
        })}
      </div>

      {isViewMode && (
        <WarningMessage className={styles.viewModeWarning}>
          {renderText(lang('$view_only_wallet_receive_warning'))}
        </WarningMessage>
      )}

      {isLedger && (
        <div className={buildClassName(commonStyles.contentTitle, styles.contentTitleLedger)}>
          {renderText(lang('$ledger_verify_address'))}
          {' '}
          <a href="#" onClick={handleVerify} className={styles.dottedLink}>
            {lang('Verify now')}
          </a>
        </div>
      )}

      {!isViewMode && (
        <Actions
          chain={chain}
          isActive={isActive}
          isSwapAllowed={isSwapAllowed}
          isOnRampAllowed={isOnRampAllowed}
          onClose={onClose}
        />
      )}
    </div>
  );
}

export default memo(Address);
