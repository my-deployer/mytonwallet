import type { ApiPerpsSwapDepositSource, ApiSwapCexLabel, ApiSwapHistoryItem } from '../../api/types';

import { CHANGELLY_TRACKING_URL, NEAR_INTENTS_EXPLORER_URL, RELAY_EXPLORER_URL } from '../../config';

type ApiSwapCex = NonNullable<ApiSwapHistoryItem['cex']>;

// Names for an estimate that omits `providerName`
const CEX_PROVIDER_NAMES: Partial<Record<ApiSwapCexLabel, string>> = {
  changelly: 'Changelly',
  'near-intents': 'NEAR Intents',
  relay: 'Relay',
};

export function isChangellyCexLabel(cexLabel?: ApiSwapCexLabel | null) {
  return !cexLabel || cexLabel === 'changelly';
}

/** Whether two labels name the same exchange: none, or an empty one, is Changelly */
export function isSameCexLabel(a?: string | null, b?: string | null) {
  return (a || 'changelly') === (b || 'changelly');
}

/** NEAR Intents checks the addresses of a swap against lists of flagged addresses instead of the user's identity */
export function getIsAmlScreeningOnlyCexLabel(cexLabel?: ApiSwapCexLabel) {
  return cexLabel === 'near-intents';
}

/**
 * A swap without a label, or with an empty one, comes from Changelly, and a label this build does not know is named as
 * it is
 */
export function getCexProviderName(cexLabel?: ApiSwapCexLabel | null, providerName?: string) {
  const label = cexLabel || 'changelly';
  const knownName = Object.hasOwn(CEX_PROVIDER_NAMES, label) ? CEX_PROVIDER_NAMES[label] : undefined;

  return providerName?.trim() || knownName || label;
}

/** The swap history label of the exchange a perps deposit went through. A deposit that names none is Near Intents. */
export function getPerpsDepositCexLabel(source?: ApiPerpsSwapDepositSource): ApiSwapCexLabel {
  return source === 'relay' ? 'relay' : 'near-intents';
}

export function getCexExternalExchangeId(cex?: ApiSwapCex) {
  return cex?.transactionId;
}

export function getCexTrackingUrl(
  cexLabel: ApiSwapCexLabel | undefined,
  cex: Pick<ApiSwapCex, 'transactionId' | 'payinAddress' | 'payinExtraId'>,
) {
  if (isChangellyCexLabel(cexLabel)) {
    return `${CHANGELLY_TRACKING_URL}${encodeURIComponent(cex.transactionId)}`;
  }

  // The explorer finds a swap by its deposit address, not by the swap ID.
  // Its URL format for a deposit with a memo is not documented, so such a swap gets no link.
  if (cexLabel === 'near-intents' && !cex.payinExtraId) {
    return `${NEAR_INTENTS_EXPLORER_URL}${encodeURIComponent(cex.payinAddress)}`;
  }

  // Relay names the order by its request id
  if (cexLabel === 'relay') {
    return `${RELAY_EXPLORER_URL}${encodeURIComponent(cex.transactionId)}`;
  }

  return undefined;
}
