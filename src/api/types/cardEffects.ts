export const CARD_EFFECT_POLARITY = {
  roundUpStakingApy: 'positive',
  holdComparison: 'positive',
  largeSwapFeeWaiver: 'positive',
  swapFeeDiscount: 'positive',
  liquidationSimulator: 'positive',
  tradeReplay: 'positive',
  extraAgentQuota: 'positive',
  devilsAdvocate: 'positive',
  assetCorrelations: 'positive',
  newsOnChart: 'positive',

  hidePortfolioTotal: 'negative',
  missedProfit: 'negative',
  anxietyIndex: 'negative',
  mirrorHome: 'negative',
  swapSnobbery: 'negative',
  swapRoundTrip: 'negative',
  worstTrade: 'negative',
  doubleBottom: 'negative',
  tradeRoast: 'negative',
  poetryOnly: 'negative',
  repeatQuestion: 'negative',
  tradeExplanation: 'negative',
  grayscaleHome: 'negative',
  hideFavoriteAssets: 'negative',
  nightShift: 'negative',
} as const;

type EffectType = keyof typeof CARD_EFFECT_POLARITY;

export type ApiWalletCardEffect =
  | { type: 'swapFeeDiscount'; percent: number }
  | { type: 'extraAgentQuota'; units: number }
  | { type: Exclude<EffectType, 'swapFeeDiscount' | 'extraAgentQuota'> };

/** Epoch milliseconds. A missing field means the visit has no corresponding effect. */
export type ApiWalletCardVisit = {
  anxietyIndex?: { visitCount: number; previousVisitAt: number; expiresAt: number };
  nightShift?: { visitCount: number; openedAt: number; expiresAt: number };
};
