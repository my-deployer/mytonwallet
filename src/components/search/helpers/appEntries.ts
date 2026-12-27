import type { SearchActionEntry, SearchSettingEntry } from '../types';
import { SettingsState } from '../../../global/types';

import aboutImg from '../../../assets/settings/settings_about.svg';
import appearanceImg from '../../../assets/settings/settings_appearance.svg';
import assetsActivityImg from '../../../assets/settings/settings_assets-activity.svg';
import connectedDappsImg from '../../../assets/settings/settings_connected-dapps.svg';
import disclaimerImg from '../../../assets/settings/settings_disclaimer.svg';
import languageImg from '../../../assets/settings/settings_language.svg';
import notificationsImg from '../../../assets/settings/settings_notifications.svg';
import securityImg from '../../../assets/settings/settings_security.svg';
import tonWalletsImg from '../../../assets/settings/settings_ton-wallets.svg';
import walletVersionImg from '../../../assets/settings/settings_wallet-version.svg';

// Titles, aliases and keywords follow the iOS `UniversalSearchAppEntries` and the Android `AppSearchEntries`

export const SEARCH_ACTION_ENTRIES: SearchActionEntry[] = [
  {
    id: 'fund',
    titleKey: 'Fund',
    aliasKeys: ['Receive', 'Add Crypto'],
    keywords: ['deposit'],
    iconClassName: 'icon-action-add',
  },
  {
    id: 'send',
    titleKey: 'Send',
    keywords: ['transfer'],
    iconClassName: 'icon-action-send',
  },
  {
    id: 'swap',
    titleKey: 'Trade',
    aliasKeys: ['Swap'],
    keywords: ['exchange', 'convert'],
    iconClassName: 'icon-action-swap',
  },
  {
    id: 'earn',
    titleKey: 'Earn',
    aliasKeys: ['Stake'],
    keywords: ['staking'],
    iconClassName: 'icon-action-earn',
  },
  {
    id: 'buyWithCard',
    titleKey: 'Buy with Card',
    aliasKeys: ['Buy'],
    iconClassName: 'icon-card',
  },
];

export const SEARCH_SETTING_ENTRIES: SearchSettingEntry[] = [
  {
    id: 'appearance',
    state: SettingsState.Appearance,
    titleKey: 'Appearance',
    subtitleKey: 'Night Mode, Palette, Card',
    aliasKeys: ['Theme', 'Palette'],
    keywords: ['night mode', 'dark mode'],
    iconUrl: appearanceImg,
  },
  {
    id: 'notifications',
    state: SettingsState.PushNotifications,
    titleKey: 'Sounds',
    aliasKeys: ['Notifications', 'Sounds'],
    iconUrl: notificationsImg,
  },
  {
    id: 'assets',
    state: SettingsState.Assets,
    titleKey: 'Assets & Activity',
    subtitleKey: 'Base Currency, Token Order, Hidden NFTs',
    aliasKeys: ['Base Currency'],
    keywords: ['token order'],
    iconUrl: assetsActivityImg,
  },
  {
    id: 'dapps',
    state: SettingsState.Dapps,
    titleKey: 'Connected Apps',
    aliasKeys: ['Connected Sites'],
    keywords: ['dapps', 'disconnect'],
    iconUrl: connectedDappsImg,
  },
  {
    id: 'language',
    state: SettingsState.Language,
    titleKey: 'Language',
    iconUrl: languageImg,
  },
  {
    id: 'wallet-versions',
    state: SettingsState.WalletVersions,
    titleKey: 'Wallet Versions',
    subtitleKey: 'Your assets on other TON contracts',
    iconUrl: tonWalletsImg,
  },
  {
    id: 'security',
    state: SettingsState.Security,
    titleKey: 'Security',
    iconUrl: securityImg,
  },
  {
    id: 'subwallets',
    state: SettingsState.WalletVariants,
    titleKey: 'Subwallets',
    subtitleKey: 'Other addresses for this wallet',
    iconUrl: walletVersionImg,
  },
  {
    id: 'hidden-nfts',
    state: SettingsState.HiddenNfts,
    titleKey: 'Hidden NFTs',
    iconUrl: assetsActivityImg,
  },
  {
    id: 'disclaimer',
    state: SettingsState.Disclaimer,
    titleKey: 'Use Responsibly',
    iconUrl: disclaimerImg,
  },
  {
    id: 'about',
    state: SettingsState.About,
    titleKey: 'About',
    iconUrl: aboutImg,
  },
];
