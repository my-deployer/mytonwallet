import React, { memo, useEffect, useMemo } from '../../../../lib/teact/teact';
import { getActions } from '../../../../global';

import type { ApiChain, ApiSwapActivity } from '../../../../api/types';
import type { Account } from '../../../../global/types';
import type { SwapActivityTokens } from './helpers/swapActivity';
import { SwapType } from '../../../../global/types';

import { CEX_WAITING_DEADLINE } from '../../../../config';
import { getTonAggregatedSwapDetailsTraceId } from '../../../../util/activities/tonDetails';
import buildClassName from '../../../../util/buildClassName';
import { getChainTitle, getIsSupportedChain } from '../../../../util/chain';
import { formatCurrencyExact } from '../../../../util/formatNumber';
import { getCexExternalExchangeId, getCexTrackingUrl } from '../../../../util/swap/cex';
import getChainNetworkName from '../../../../util/swap/getChainNetworkName';
import { getIsInternalSwap, getSwapType } from '../../../../util/swap/getSwapType';
import { getLifiReceivedToken } from '../../../../util/swap/lifiHistory';
import { getSwapTransactionIdRows } from '../../../../util/swap/transactionIds';
import { getChainByTokenId } from '../../../../util/tokens';
import { getExplorerTransactionUrl } from '../../../../util/url';
import { getSwapActivityStatus, resolveSwapActivityToken } from './helpers/swapActivity';

import useLang from '../../../../hooks/useLang';
import useLastCallback from '../../../../hooks/useLastCallback';
import useQrCode from '../../../../hooks/useQrCode';

import CexSupportText from '../../../common/CexSupportText';
import Countdown from '../../../common/Countdown';
import SwapTokensInfo from '../../../common/SwapTokensInfo';
import TransactionFee from '../../../common/TransactionFee';
import Button from '../../../ui/Button';
import InteractiveTextField from '../../../ui/InteractiveTextField';

import modalStyles from '../../../ui/Modal.module.scss';
import styles from './TransactionModal.module.scss';

const cexSupportClassNames = {
  description: styles.cexDescription,
  descriptionBold: styles.cexDescriptionBold,
  supportContact: styles.cexSupportContact,
};

interface OwnProps extends SwapActivityTokens {
  activity: ApiSwapActivity;
  isActive: boolean;
  /** The swap is a step of a route: the route itself pays its deposit, and only the whole route can be repeated */
  isRouteStep?: boolean;
  accountChains?: Account['byChain'];
  isSwapDisabled?: boolean;
  isSensitiveDataHidden?: true;
  isTestnet?: boolean;
  selectedExplorerIds?: Partial<Record<ApiChain, string>>;
  onTokenClick: (tokenId: string) => void;
  onClose: NoneToVoidFunction;
}

/** The details of one swap under their title: a swap of its own, or a step of a route */
function SwapActivityContent({
  activity,
  isActive,
  isRouteStep,
  tokensByTokenId,
  swapTokensByTokenId,
  accountChains,
  isSwapDisabled,
  isSensitiveDataHidden,
  isTestnet,
  selectedExplorerIds,
  onTokenClick,
  onClose,
}: OwnProps) {
  const {
    fetchActivityDetails,
    startSwap,
    openTransactionInfo,
  } = getActions();

  const lang = useLang();

  const {
    id, timestamp, from, to, fromAmount, toAmount, cex, lifi, networkFee = '0', shouldLoadDetails,
  } = activity;
  const { payinAddress, payoutAddress, payinExtraId } = cex || {};
  const aggregatedSwapDetailsTraceId = getTonAggregatedSwapDetailsTraceId(activity);

  const fromToken = useMemo(
    () => resolveSwapActivityToken({ swapTokensByTokenId, tokensByTokenId }, from),
    [from, swapTokensByTokenId, tokensByTokenId],
  );
  const toToken = useMemo(
    () => getLifiReceivedToken(activity, resolveSwapActivityToken({ swapTokensByTokenId, tokensByTokenId }, to)),
    [activity, to, swapTokensByTokenId, tokensByTokenId],
  );

  const isPaidFromOutside = getSwapType(from, to, accountChains ?? {}) === SwapType.CrosschainToWallet;
  const shouldRenderAddress = !(isRouteStep && isPaidFromOutside) && !getIsInternalSwap({
    from: fromToken, to: toToken, toAddress: payoutAddress, accountChains,
  });

  const {
    isPending,
    isError,
    isCexError,
    isCexHold,
    isCexWaiting,
    isCexPending,
    isCountdownFinished,
    shouldRenderCexInfo,
    cexErrorMessage,
  } = getSwapActivityStatus(lang, activity, accountChains);

  const cexTransactionId = getCexExternalExchangeId(cex);
  const isCexTransactionIdInSupportInfo = shouldRenderCexInfo && (isCexHold || isCountdownFinished);

  const handleSwapClick = useLastCallback(() => {
    onClose();
    startSwap({
      tokenInId: fromToken!.tokenId,
      tokenOutId: toToken!.tokenId,
      amountIn: fromAmount,
    });
  });

  const handleViewDetails = useLastCallback(() => {
    const chain = getChainByTokenId(from);

    if (!aggregatedSwapDetailsTraceId || !chain) {
      return;
    }

    openTransactionInfo({ txId: aggregatedSwapDetailsTraceId, chain });
  });

  useEffect(() => {
    if (id && shouldLoadDetails) fetchActivityDetails({ id });
  }, [id, shouldLoadDetails]);

  function renderFooterButton() {
    let isButtonVisible = true;
    let buttonText = 'Swap Again';

    if (lifi?.outcome === 'refunded' || lifi?.outcome === 'partial') {
      return undefined;
    }

    if (isCexWaiting) {
      return (
        <Button onClick={onClose} className={buildClassName(styles.button, styles.swapFooterButton)}>
          {lang('Close')}
        </Button>
      );
    }

    if (isCexHold) {
      isButtonVisible = false;
    } else if (isCexError) {
      if (cex?.status === 'expired' || cex?.status === 'refunded' || cex?.status === 'overdue') {
        buttonText = 'Try Again';
      }
    }

    if (!isButtonVisible) {
      return undefined;
    }

    return (
      <Button onClick={handleSwapClick} className={buildClassName(styles.button, styles.swapFooterButton)}>
        {lang(buttonText)}
      </Button>
    );
  }

  function renderCexTransactionId(transactionId: string, copyNotification: string) {
    const trackingUrl = getCexTrackingUrl(activity.cexLabel, cex!);

    return (
      <InteractiveTextField
        text={transactionId}
        textClassName={styles.cexTransactionId}
        addressUrl={trackingUrl}
        shareLink={trackingUrl}
        copyNotification={copyNotification}
        noSavedAddress
      />
    );
  }

  function renderSwapProviderId(transactionId: string) {
    const providerName = cex?.providerName;

    return (
      <div className={styles.textFieldWrapper}>
        <span className={styles.textFieldLabel}>
          {providerName ? lang('Swap ID for %provider%', { provider: providerName }) : lang('Swap ID')}
        </span>
        {renderCexTransactionId(transactionId, lang('Swap ID Copied'))}
      </div>
    );
  }

  function renderCexInformation() {
    if (isCexHold) {
      return (
        <div className={styles.textFieldWrapper}>
          <CexSupportText cex={cex} isHold classNames={cexSupportClassNames}>
            {cexTransactionId && renderCexTransactionId(cexTransactionId, lang('External Exchange ID Copied'))}
          </CexSupportText>
        </div>
      );
    }

    return (
      <div className={buildClassName(styles.textFieldWrapper, styles.swapSupportBlock)}>
        {cexErrorMessage && <span className={styles.errorCexMessage}>{cexErrorMessage}</span>}

        {isCexPending && (
          <span className={buildClassName(styles.cexDescription)}>
            {lang('Swaps like this usually take a few minutes. In rare cases, up to two hours.')}
          </span>
        )}
        {isCountdownFinished && (
          <CexSupportText cex={cex} classNames={cexSupportClassNames}>
            {cexTransactionId && renderCexTransactionId(cexTransactionId, lang('External Exchange ID Copied'))}
          </CexSupportText>
        )}
      </div>
    );
  }

  function renderMemo() {
    if (!payinExtraId) return undefined;

    return (
      <div className={styles.textFieldWrapper}>
        <span className={styles.textFieldLabel}>
          {lang('Memo')}
        </span>
        <InteractiveTextField
          address={payinExtraId}
          copyNotification={lang('Memo Copied')}
          noSavedAddress
          noExplorer
        />
      </div>
    );
  }

  function renderTransactionIds() {
    const transactionIdRows = getSwapTransactionIdRows(activity);
    if (!transactionIdRows.length) return undefined;

    return transactionIdRows.map(({ label, hash, chain, traceId }) => {
      const transactionUrl = getExplorerTransactionUrl(
        chain,
        { hash, traceId },
        isTestnet,
        selectedExplorerIds?.[chain],
      );

      return (
        <div key={`${label}-${hash}`} className={styles.textFieldWrapper}>
          <span className={styles.textFieldLabel}>
            {lang(label)}
          </span>
          <InteractiveTextField
            noSavedAddress
            address={hash}
            addressUrl={transactionUrl}
            traceId={traceId}
            chain={chain}
            isTransaction
            copyNotification={lang('Transaction ID Copied')}
          />
        </div>
      );
    });
  }

  function renderFee() {
    if (!(Number(networkFee) || shouldLoadDetails) || !fromToken) {
      return undefined;
    }

    const terms = activity.extra?.isGasless ? { token: networkFee } : { native: networkFee };

    return (
      <TransactionFee
        terms={terms}
        token={fromToken}
        precision={isPending ? 'approximate' : 'exact'}
        isLoading={shouldLoadDetails}
      />
    );
  }

  function renderAddress() {
    const address = isPaidFromOutside ? payinAddress : payoutAddress;
    const token = isPaidFromOutside ? fromToken : toToken;
    const chain = getIsSupportedChain(token?.chain) ? token.chain : undefined;

    if (!address) {
      return undefined;
    }

    const isOwnAddress = !!chain && accountChains?.[chain]?.address === address;
    const label = isPaidFromOutside
      ? lang('Address for %blockchain% transfer', { blockchain: token?.name })
      : lang(isOwnAddress ? 'Your %blockchain% Address' : 'Receiver %blockchain% Address', {
        blockchain: chain ? getChainTitle(chain) : token?.name,
      });

    return (
      <div className={styles.textFieldWrapper}>
        <span className={styles.textFieldLabel}>{label}</span>
        <InteractiveTextField
          chain={chain}
          address={address}
          copyNotification={lang('%chain% Address Copied', { chain: chain ? getChainTitle(chain) : '' }) as string}
          noSavedAddress
          noExplorer
          noDimming
        />
      </div>
    );
  }

  function renderSwapInfo() {
    if (isCexWaiting) {
      const chain = getIsSupportedChain(fromToken?.chain) ? fromToken.chain : undefined;

      return (
        <div className={styles.cexInfoBlock}>
          {renderFee()}
          <span className={styles.cexDescription}>{lang('$swap_cex_to_wallet_description', {
            value: (
              <span className={styles.cexDescriptionBold}>
                {formatCurrencyExact(fromAmount, fromToken?.symbol ?? '')}
              </span>
            ),
            blockchain: (
              <span className={styles.cexDescriptionBold}>
                {getChainNetworkName(fromToken?.chain)}
              </span>
            ),
            time: <Countdown timestamp={timestamp} deadline={CEX_WAITING_DEADLINE} />,
          })}
          </span>
          <InteractiveTextField
            chain={chain}
            address={payinAddress}
            copyNotification={lang('%chain% Address Copied', { chain: chain ? getChainTitle(chain) : '' }) as string}
            noSavedAddress
            noExplorer
            noDimming
          />
          {renderMemo()}
          {payinAddress && !payinExtraId && <AddressQr isActive={isActive} address={payinAddress} />}
        </div>
      );
    }

    return (
      <>
        {renderFee()}
        {shouldRenderAddress && renderAddress()}
        {shouldRenderAddress && renderMemo()}
      </>
    );
  }

  const footerButton = !isSwapDisabled && !isRouteStep ? renderFooterButton() : undefined;

  const viewDetailsButton = aggregatedSwapDetailsTraceId ? (
    <Button onClick={handleViewDetails} className={buildClassName(styles.button, styles.swapFooterButton)}>
      {lang('View details')}
    </Button>
  ) : undefined;

  const shouldRenderFooter = footerButton || viewDetailsButton;
  const shouldUseGridFooter = Boolean(footerButton && viewDetailsButton);

  return (
    <div className={modalStyles.transitionContent}>
      <SwapTokensInfo
        isSensitiveDataHidden={isSensitiveDataHidden}
        tokenIn={fromToken}
        amountIn={fromAmount}
        tokenOut={toToken}
        amountOut={toAmount}
        isError={isError || isCexError}
        onTokenClick={onTokenClick}
      />
      <div className={styles.infoBlock}>
        {renderSwapInfo()}
        {shouldRenderCexInfo && renderCexInformation()}
        {renderTransactionIds()}
        {cexTransactionId && !isCexTransactionIdInSupportInfo && renderSwapProviderId(cexTransactionId)}
      </div>
      {shouldRenderFooter && (
        <div className={buildClassName(styles.footer, shouldUseGridFooter && styles.swapFooter)}>
          {viewDetailsButton}
          {footerButton}
        </div>
      )}
    </div>
  );
}

export default memo(SwapActivityContent);

function AddressQr({ isActive, address }: { isActive: boolean; address: string }) {
  const { qrCodeRef, isInitialized } = useQrCode({
    address,
    isActive,
    hiddenClassName: styles.qrCodeHidden,
    hideLogo: true,
  });

  return <div className={buildClassName(styles.qrCode, !isInitialized && styles.qrCodeHidden)} ref={qrCodeRef} />;
}
