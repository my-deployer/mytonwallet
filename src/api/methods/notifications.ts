import type {
  ApiEnrollNewsExperimentProps, ApiNewsEnrollment, ApiNewsExperimentEvents,
  ApiNotificationAddress, ApiNotificationPreferences, ApiNotificationsAccountValue, ApiSetNewsNotificationsProps,
  ApiSubscribeNotificationsProps, ApiSubscribeNotificationsResult,
  ApiUnsubscribeNotificationsProps,
} from '../types';

import { parseAccountId } from '../../util/account';
import { getChainConfig, getOrderedAccountChains } from '../../util/chain';
import { logDebugError } from '../../util/logs';
import { fetchStoredAccounts } from '../common/accounts';
import { callBackendPost } from '../common/backend';
import { getPerpsNotificationAddress } from '../common/perps';
import { createStorageTaskQueue } from '../common/storageTaskQueue';
import { handleServerError } from '../errors';

const notificationQueue = createStorageTaskQueue();
type AddressPair = Pick<ApiNotificationAddress, 'chain' | 'address'>;

export const subscribeNotifications = notificationQueue.wrap(async (props: ApiSubscribeNotificationsProps) => {
  try {
    const { accountIds, accountTitles, preferencesByAccountId, ...request } = props;
    const byAccountId = await getNotificationAddresses(accountIds, accountTitles, preferencesByAccountId);
    const hasPreferences = preferencesByAccountId !== undefined || request.isMarketingEnabled !== undefined;
    if (hasPreferences && request.replaceAll && accountIds.some((id) => !byAccountId[id])) {
      // Never replace a device's subscriptions with an incomplete snapshot during account removal or reload.
      throw new Error('Notification wallet unavailable');
    }
    const addresses = Object.values(byAccountId).flat();
    const result = await callBackendPost<{
      ok: true;
      addressKeys: Record<string, ApiNotificationsAccountValue>;
      isInstallationSaved?: boolean;
      appliedAddresses?: AddressPair[];
      rejectedAddresses?: AddressPair[];
    }>(
      '/notifications/subscribe', { ...request, addresses }, { shouldRetry: true },
    );
    // A legacy server can accept the addresses and silently ignore the preferences. An address alone is
    // ambiguous when the same EVM wallet is subscribed to multiple networks.
    const includesPair = (list: AddressPair[] | undefined, { address, chain }: ApiNotificationAddress) => list?.some(
      (item) => item.address === address && item.chain === chain,
    ) ?? false;
    const isDeviceChoiceConfirmed = request.isMarketingEnabled === undefined || result.isInstallationSaved === true;

    return {
      ok: result.ok,
      accountIds: Object.keys(byAccountId).filter((id) => (
        byAccountId[id].some((item) => result.appliedAddresses
          ? includesPair(result.appliedAddresses, item)
          : Object.hasOwn(result.addressKeys, item.address))
      )),
      ...(hasPreferences && {
        // A service address won't be accepted on retry. Only a missing receipt needs another attempt.
        arePreferencesApplied: isDeviceChoiceConfirmed && addresses.every((item) => (
          includesPair(result.appliedAddresses, item) || includesPair(result.rejectedAddresses, item)
        )),
      }),
    } satisfies ApiSubscribeNotificationsResult;
  } catch (err) {
    logDebugError('subscribeNotifications', err);
    return handleServerError(err);
  }
});

export const unsubscribeNotifications = notificationQueue.wrap(async (props: ApiUnsubscribeNotificationsProps) => {
  try {
    const { accountIds, ...request } = props;
    const addresses = Object.values(await getNotificationAddresses(accountIds)).flat();
    return await sendUnsubscribeNotifications(request.userToken, addresses);
  } catch (err) {
    logDebugError('unsubscribeNotifications', err);
    return handleServerError(err);
  }
});

// Resolve while the accounts are still stored; the caller sends only after local removal succeeds
export async function prepareNotificationsUnsubscribe(
  accountIds: string[], userToken: string, temporaryAccountIds: string[] = [],
) {
  try {
    const permanentIds = accountIds.filter((id) => !temporaryAccountIds.includes(id));
    const addresses = Object.values(await getNotificationAddresses(permanentIds)).flat();
    if (!addresses.length) return undefined;
    return () => notificationQueue.run(() => sendUnsubscribeNotifications(userToken, addresses)).catch((err) => {
      logDebugError('unsubscribeNotifications', err);
    });
  } catch (err) {
    logDebugError('prepareNotificationsUnsubscribe', err);
    return undefined;
  }
}

function sendUnsubscribeNotifications(userToken: string, addresses: ApiNotificationAddress[]) {
  return callBackendPost<{ ok: true }>(
    '/notifications/unsubscribe', { userToken, addresses }, { shouldRetry: true },
  );
}

export async function setNewsNotifications(
  props: ApiSetNewsNotificationsProps,
): Promise<{ ok: true } | ReturnType<typeof handleServerError>> {
  const {
    mode, userToken, platform, langCode, digestHour, digestMinute, timeZone, installationKey, supportsNewsChannel,
  } = props;
  const digestUnsubscribe = { userToken, ...(installationKey && { installationKey }) };
  const channel = platform === 'android' && supportsNewsChannel ? { supportsNewsChannel } : {};

  try {
    switch (mode) {
      case 'off':
        if (platform === 'android' && installationKey) {
          return await callBackendPost<{ ok: true }>(
            '/notifications/news-digest/unsubscribe', { ...digestUnsubscribe, unsubscribeNews: true },
            { shouldRetry: true },
          );
        }
        await callBackendPost<{ ok: true }>(
          '/notifications/news-digest/unsubscribe', digestUnsubscribe, { shouldRetry: true },
        );
        return await callBackendPost<{ ok: true }>(
          '/notifications/news/unsubscribe', { userToken }, { shouldRetry: true },
        );
      case 'digest':
        await callBackendPost<{ ok: true }>(
          '/notifications/news-digest/subscribe',
          {
            userToken, platform, hour: digestHour, minute: digestMinute, timezone: timeZone, langCode, ...channel,
          },
          { shouldRetry: true },
        );
        return await callBackendPost<{ ok: true }>(
          '/notifications/news/unsubscribe', { userToken }, { shouldRetry: true },
        );
      case 'news':
        await callBackendPost<{ ok: true }>(
          '/notifications/news/subscribe', { userToken, platform, langCode, ...channel }, { shouldRetry: true },
        );
        return await callBackendPost<{ ok: true }>(
          '/notifications/news-digest/unsubscribe', digestUnsubscribe, { shouldRetry: true },
        );
    }
  } catch (err) {
    logDebugError('setNewsNotifications', err);
    return handleServerError(err);
  }
}

export async function enrollNewsExperiment(props: ApiEnrollNewsExperimentProps) {
  const { digestHour: hour, digestMinute: minute, timeZone: timezone, ...rest } = props;
  try {
    return await callBackendPost<ApiNewsEnrollment>(
      '/notifications/news/experiment/enroll', { ...rest, hour, minute, timezone }, { shouldRetry: true },
    );
  } catch (err) {
    logDebugError('enrollNewsExperiment', err);
    return handleServerError(err);
  }
}

export async function reportNewsExperimentEvents(props: ApiNewsExperimentEvents) {
  try {
    return await callBackendPost<{ ok: true } | { ok: false; accepted: number[]; rejected?: number[] }>(
      '/notifications/news/experiment/events', props, { shouldRetry: true },
    );
  } catch (err) {
    logDebugError('reportNewsExperimentEvents', err);
    return handleServerError(err);
  }
}

async function getNotificationAddresses(
  accountIds: string[],
  titles: Record<string, string> = {},
  preferences?: Record<string, ApiNotificationPreferences>,
) {
  const accounts = await fetchStoredAccounts();
  const result: Record<string, ApiNotificationAddress[]> = {};
  for (const accountId of accountIds) {
    const account = accounts[accountId];
    if (!account) continue;
    const { network } = parseAccountId(accountId);
    const fields = {
      title: titles[accountId] ?? '',
      ...(preferences?.[accountId] && { preferences: preferences[accountId] }),
    };
    const addresses = getOrderedAccountChains(account.byChain)
      .filter((chain) => getChainConfig(chain).pushNotificationNetworks.includes(network))
      .map((chain) => ({
        chain,
        address: account.byChain[chain]!.address,
        ...fields,
      }));
    const perpsAddress = getPerpsNotificationAddress(account, network);
    if (perpsAddress && !addresses.some(({ chain, address }) => (
      chain === perpsAddress.chain && address.toLowerCase() === perpsAddress.address.toLowerCase()
    ))) {
      addresses.push({ ...perpsAddress, ...fields });
    }
    if (addresses.length) result[accountId] = addresses;
  }
  return result;
}
