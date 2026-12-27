import type { ApiWalletCardEffect } from '../types/cardEffects';
import { CARD_EFFECT_POLARITY } from '../types/cardEffects';

function isEffectType(value: unknown): value is ApiWalletCardEffect['type'] {
  return typeof value === 'string' && Object.hasOwn(CARD_EFFECT_POLARITY, value);
}

// Validate the set as a whole. Dropping just one unknown effect could remove a trade-off.
export function readCardEffects(input: unknown): ApiWalletCardEffect[] | undefined {
  if (!Array.isArray(input) || input.length > 5) return undefined;
  const seen = new Set<string>();
  const counts = { positive: 0, negative: 0 };
  const effects: ApiWalletCardEffect[] = [];
  for (const effect of input) {
    if (!effect || typeof effect !== 'object' || Array.isArray(effect)) return undefined;
    const { type, percent, units } = effect as Record<string, unknown>;
    if (!isEffectType(type) || seen.has(type)) return undefined;
    seen.add(type);
    counts[CARD_EFFECT_POLARITY[type]]++;
    if (counts.positive > 2 || counts.negative > 3) return undefined;

    const fields = Object.keys(effect).length;
    if (type === 'swapFeeDiscount') {
      if (fields !== 2 || typeof percent !== 'number' || !Number.isInteger(percent) || percent < 8 || percent > 20) {
        return undefined;
      }
      effects.push({ type, percent });
    } else if (type === 'extraAgentQuota') {
      if (fields !== 2 || typeof units !== 'number' || !Number.isSafeInteger(units) || units < 1) return undefined;
      effects.push({ type, units });
    } else {
      if (fields !== 1) return undefined;
      effects.push({ type });
    }
  }
  return effects;
}
