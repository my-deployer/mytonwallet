import React, { memo, useEffect, useMemo } from '../../../lib/teact/teact';
import { getActions, withGlobal } from '../../../global';

import type { ApiPerpsMarginTopUpActivity, ApiPerpsMarketAsset, ApiPerpsOperation } from '../../../api/types';
import type { PerpsCurrency, PerpsOpenedTrade, PerpsOperationReceipt } from '../../../global/types';

import {
  selectCurrentAccountState, selectPerpsCurrency, selectPerpsMarketAssetsByName,
  selectPerpsOpenedMarginTopUp, selectPerpsOpenedTrade,
} from '../../../global/selectors';
import { findSubmittedPerpsOperation } from '../helpers/perpsActivity';
import { buildFillReceipt, buildMarginTopUpReceipt, buildOperationReceipt } from '../helpers/perpsReceipt';

import useCurrentOrPrev from '../../../hooks/useCurrentOrPrev';
import useLastCallback from '../../../hooks/useLastCallback';
import usePerpsOperationRefresh from '../hooks/usePerpsOperationRefresh';

import Modal from '../../ui/Modal';
import Receipt from '../trade/Receipt';

import tradeStyles from '../trade/TradeModal.module.scss';

interface StateProps {
  trade?: PerpsOpenedTrade;
  marginTopUp?: ApiPerpsMarginTopUpActivity;
  assetsByName?: Record<string, ApiPerpsMarketAsset>;
  operations?: Record<string, ApiPerpsOperation>;
  receipts?: Record<string, PerpsOperationReceipt>;
  currency: PerpsCurrency;
  isSensitiveDataHidden?: true;
}

/**
 * The receipt of a trade from the history. A trade this app submitted shows the receipt of its operation and follows
 * it, as on iOS.
 */
function ActivityModal({
  trade, marginTopUp, assetsByName, operations, receipts, currency, isSensitiveDataHidden,
}: StateProps) {
  const { closePerpsActivity, openPerpsOperation, loadPerpsReceiptDetails } = getActions();

  const isOpen = Boolean(trade || marginTopUp);
  const activity = useCurrentOrPrev(trade ?? marginTopUp, true);
  const topUp = activity && 'activityId' in activity ? activity : undefined;
  const { fill, isPending } = activity && 'fill' in activity ? activity : {};
  const asset = topUp ? Object.values(assetsByName ?? {}).find(({ id }) => id === topUp.assetId)
    : fill && assetsByName?.[fill.coin];
  // The operation this app submitted for the trade tells whether it still waits for a withdrawal
  const operation = useMemo(
    () => (fill ? findSubmittedPerpsOperation(fill, asset?.id, operations) : undefined),
    [asset, fill, operations],
  );
  const operationReceipt = operation && receipts?.[operation.id];

  const receipt = useMemo(() => {
    if (topUp) return buildMarginTopUpReceipt(topUp, asset);
    if (!fill) return undefined;

    return operation && operationReceipt
      ? buildOperationReceipt(operation, operationReceipt.quote, asset, {
        fill, position: operationReceipt.position, details: operationReceipt.details,
      })
      : buildFillReceipt(fill, asset, operation, isPending);
  }, [asset, fill, isPending, operation, operationReceipt, topUp]);

  usePerpsOperationRefresh(true, isOpen ? operation : undefined);

  const operationId = operation?.id;
  const hasOperationReceipt = Boolean(operationReceipt);
  useEffect(() => {
    if (isOpen && operationId && hasOperationReceipt) loadPerpsReceiptDetails({ operationId });
  }, [isOpen, hasOperationReceipt, operationId]);

  const handleStatusClick = useLastCallback(() => {
    closePerpsActivity();
    openPerpsOperation({ operationId: operation!.id });
  });

  return (
    <Modal
      isOpen={isOpen}
      dialogClassName={tradeStyles.receiptDialog}
      onClose={closePerpsActivity}
    >
      {receipt && (
        <Receipt
          data={receipt}
          asset={asset}
          currency={currency}
          isSensitiveDataHidden={isSensitiveDataHidden}
          onStatusClick={operation && handleStatusClick}
          onClose={closePerpsActivity}
        />
      )}
    </Modal>
  );
}

export default memo(withGlobal((global): StateProps => {
  const accountState = selectCurrentAccountState(global);

  return {
    trade: selectPerpsOpenedTrade(global),
    marginTopUp: selectPerpsOpenedMarginTopUp(global),
    assetsByName: selectPerpsMarketAssetsByName(global),
    operations: accountState?.perpsOperations,
    receipts: accountState?.perpsReceipts,
    currency: selectPerpsCurrency(global),
    isSensitiveDataHidden: global.settings.isSensitiveDataHidden,
  };
})(ActivityModal));
