import { IS_GRAMWALLET } from '../../config';

export const TON_PROTOCOL = 'ton://';
export const TONCONNECT_PROTOCOL = 'tc://';
export const TONCONNECT_PROTOCOL_SELF = IS_GRAMWALLET ? 'gramwallet-tc://' : 'mytonwallet-tc://';
export const SELF_PROTOCOL = IS_GRAMWALLET ? 'gramwallet://' : 'mtw://';
export const SELF_UNIVERSAL_URLS = IS_GRAMWALLET
  ? ['https://go.gramwallet.io']
  : ['https://my.tt', 'https://go.mytonwallet.org'];
export const TONCONNECT_UNIVERSAL_URL = IS_GRAMWALLET
  ? 'https://connect.gramwallet.io'
  : 'https://connect.mytonwallet.org';
export const CHECKIN_URL = 'https://checkin.mytonwallet.org';
export const WALLETCONNECT_PROTOCOL = 'wc:';
export const WALLETCONNECT_DEEPLINK = IS_GRAMWALLET ? 'gramwallet-wc://' : 'mywallet-wc://';
export const WALLETCONNECT_UNIVERSAL_URLS = IS_GRAMWALLET
  ? ['https://connect.gramwallet.io/wc']
  : ['https://connect.mywallet.io/wc', 'https://connect.mytonwallet.org/wc'];
export const TONCOIN_TICKERS: ReadonlySet<string> = new Set(['gram', 'ton', 'toncoin']);
