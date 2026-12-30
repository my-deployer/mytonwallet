import type { UiAddonTransferContext } from '../../../addons';
import type { ApiActivity, ApiFuturesActivity, ApiHistoryList } from '../../../api/types';
import type { UserToken } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';
import type { PlotMarker } from '../sections/Plot';
import type { PlotMarkerDetailsRow } from '../sections/PlotMarkerDetails';

import {
  getSwapTitle,
  getTransactionAmountDisplayMode,
  getTransactionTitle,
  STAKING_TRANSACTION_TYPES,
} from '../../../util/activities';
import { getAssetAmountFractionDigits } from '../../../util/assetPrecision';
import { bigintAbs } from '../../../util/bigint';
import { SECOND } from '../../../util/dateFormat';
import { toDecimal } from '../../../util/decimals';
import { formatCurrencyExtended } from '../../../util/formatNumber';
import { getSwapDisplay } from '../../../util/swap/route';
import { getUiAddon } from '../../../addons';

/** The activities the chart marks. A perps operation is no trade of the token: the Futures screens show it. */
type MarkedActivity = Exclude<ApiActivity, ApiFuturesActivity>;

export function buildActivityMarkers(
  history: ApiHistoryList,
  activityIds: readonly string[],
  byId: Record<string, ApiActivity>,
  tokenId: string,
): PlotMarker[] {
  const firstTime = history[0][0];
  const markers: PlotMarker[] = [];

  for (const id of activityIds) {
    const activity = byId[id];
    if (!activity) continue;

    const time = activity.timestamp / SECOND;
    if (time < firstTime || !getIsMarked(activity, tokenId)) continue;

    markers.push({ key: id, time, tone: getIsIncoming(activity, tokenId) ? 'positive' : 'negative' });
  }

  return markers;
}

export function buildActivityMarkerRows(
  lang: LangFn,
  activities: ApiActivity[],
  token: UserToken,
  addonTransferData: unknown,
  addonTransferContext: UiAddonTransferContext,
): PlotMarkerDetailsRow[] {
  return activities.flatMap((activity) => (activity.kind === 'perps' ? [] : [{
    key: activity.id,
    title: activity.kind === 'swap'
      ? getSwapTitle(activity, lang)
      : getTransactionTitle(
        activity,
        'past',
        lang,
        false,
        addonTransferData === undefined
          ? undefined
          : getUiAddon()?.activity?.getTransferLabel(activity, addonTransferData, addonTransferContext),
      ),
    amount: formatAmount(activity, token),
    amountTone: getIsIncoming(activity, token.tokenId) ? 'positive' as const : undefined,
  }]));
}

function getIsMarked(activity: ApiActivity, tokenId: string): activity is MarkedActivity {
  if (activity.kind === 'perps') return false;

  if (activity.kind === 'swap') {
    // A coin a route only passes through is neither bought nor sold by it
    const { from, to, isFailed } = getSwapDisplay(activity);

    return !isFailed
      && !activity.isCanceled
      && from !== to
      && (from === tokenId || to === tokenId);
  }

  const { type, amount, nft, status } = activity;

  return status !== 'failed'
    && !nft
    && Boolean(amount)
    && activity.tokenId === tokenId
    && (type === undefined || STAKING_TRANSACTION_TYPES.has(type));
}

function getIsIncoming(activity: MarkedActivity, tokenId: string) {
  return activity.kind === 'swap' ? getSwapDisplay(activity).to === tokenId : activity.isIncoming;
}

function formatAmount(activity: MarkedActivity, token: UserToken) {
  if (activity.kind === 'swap') {
    const { to, fromAmount, toAmount } = getSwapDisplay(activity);
    const amount = to === token.tokenId ? toAmount.replace(/^-/, '') : `-${fromAmount.replace(/^-/, '')}`;

    return formatCurrencyExtended(amount, token.symbol, false, getAssetAmountFractionDigits(token, amount));
  }

  const shouldHideSign = getTransactionAmountDisplayMode(activity) === 'noSign';
  const amount = toDecimal(shouldHideSign ? bigintAbs(activity.amount) : activity.amount, token.decimals);

  return formatCurrencyExtended(amount, token.symbol, shouldHideSign, getAssetAmountFractionDigits(token, amount));
}
