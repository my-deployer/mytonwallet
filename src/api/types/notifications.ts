import type { ApiChain } from './misc';

export type NativePlatform = 'ios' | 'android';

export type ApiNewsNotificationsMode = 'off' | 'digest' | 'news';

export interface ApiSetNewsNotificationsProps {
  mode: ApiNewsNotificationsMode;
  userToken: string;
  platform: NativePlatform;
  langCode: string;
  // Integer from 0 to 23, used for `digest`
  digestHour: number;
  // 0, 15, 30 or 45, used for `digest`
  digestMinute: number;
  // IANA time zone, used for `digest`
  timeZone: string;
  installationKey?: string;
  supportsNewsChannel?: boolean;
}

export interface ApiEnrollNewsExperimentProps extends Omit<ApiSetNewsNotificationsProps, 'mode'> {
  platform: 'android';
  installationKey: string;
  isNewInstallation: boolean;
  hasExplicitChoice: boolean;
  permissionStatus: 'granted' | 'denied';
  newsChannelEnabled: boolean;
  previousUserToken?: string;
}

export type ApiNewsEnrollment =
  | { ok: true; enrolled: false }
  | { ok: true; enrolled: true; arm: 'A' | 'B'; mode: ApiNewsNotificationsMode; observeUntil?: number };

export interface ApiNewsExperimentEvents {
  installationKey: string;
  userToken: string;
  events: ({
    observedAt: number;
  } & (
    | { kind: 'app_blocked' | 'channel_blocked' | 'enabled' | 'news_disabled' }
    | { kind: 'digest_viewed'; digestId: string }
    | { kind: 'digest_push_opened'; deliveryId: string }
  ))[];
}

export type ApiNotificationPreferences = Partial<Record<
  'incomingTransfers' | 'outgoingTransfers' | 'swaps' | 'nfts' | 'otherActivity'
  | 'stakingRewards' | 'stakingActivity' | 'domainExpiry' | 'liquidationWarnings' | 'liquidations',
  boolean
>>;

export interface ApiNotificationAddress {
  title?: string;
  address: string;
  chain: ApiChain;
  preferences?: ApiNotificationPreferences;
}

export interface ApiNotificationsAccountValue {
  key: string;
}

export interface ApiSubscribeNotificationsProps {
  userToken: string;
  platform: NativePlatform;
  langCode: string;
  accountIds: string[];
  accountTitles: Record<string, string>;
  preferencesByAccountId?: Record<string, ApiNotificationPreferences>;
  permissionStatus?: 'granted' | 'denied';
  /** Applies to the entire device. Only supplied on a full replacement. */
  isMarketingEnabled?: boolean;
  replaceAll?: boolean;
}

export interface ApiNotificationRemovalContext {
  userToken?: string;
  temporaryAccountIds?: string[];
}

export interface ApiUnsubscribeNotificationsProps {
  userToken: string;
  accountIds: string[];
}

export interface ApiSubscribeNotificationsResult {
  ok: true;
  accountIds: string[];
  arePreferencesApplied?: boolean;
}
