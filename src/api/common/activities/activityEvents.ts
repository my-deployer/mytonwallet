import type { ApiActivity } from '../../types';

import { createCallbackManager } from '../../../util/callbacks';

type OnActivities = (accountId: string, activities: readonly ApiActivity[]) => void;

/** The activities sent from the app, before anything confirms them */
export const sentActivities = createCallbackManager<OnActivities>();

/** The activities of an account that its chains bring, live or with its history */
export const receivedActivities = createCallbackManager<OnActivities>();
