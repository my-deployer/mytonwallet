import type { BackendFeature } from '../../config';
import type { GlobalState } from '../types';

export function selectIsFeatureEnabled(global: GlobalState, feature: BackendFeature) {
  return global.restrictions.enabledFeatures?.includes(feature) ?? false;
}
