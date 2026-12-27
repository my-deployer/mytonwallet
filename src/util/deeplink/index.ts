import { Address } from '@ton/core/dist/address/Address';
import { getActions, getGlobal } from '../../global';

import type { ApiChain, ApiNetwork, ApiPerpsPositionSide, ApiSite } from '../../api/types';
import type { ActionPayloads, GlobalState, TradeDirection } from '../../global/types';
import type { InstallAttributionCandidate } from '../installAttribution';
import type { OpenUrlOptions } from '../openUrl';
import { DappProtocolType } from '../../api/dappProtocols/types';
import { ContentTab, SettingsState, TransferState } from '../../global/types';

import {
  DEFAULT_SWAP_AMOUNT,
  DEFAULT_SWAP_FIRST_TOKEN_ID,
  DEFAULT_SWAP_SECOND_TOKEN_ID,
  IS_EXPLORER,
  IS_EXTENSION,
  SELF_UNIVERSAL_HOST_URL,
  TONCOIN,
  TRC20_USDT_MAINNET,
  TRX,
} from '../../config';
import { loadLegacyTokenAliasesFor, resolveCachedTokenIdentifier } from '../../global/cache';
import { getIsTinyOrScamTransaction } from '../../global/helpers';
import { reloadExploreCatalog } from '../../global/helpers/exploreCatalog';
import { findMarketByTickers } from '../../global/helpers/perps';
import {
  selectAccountStakingStates,
  selectAccountState,
  selectAccountTokenByTokenId,
  selectCanCaptureDesktopAttribution,
  selectCanReadPerps,
  selectCurrentAccount,
  selectCurrentAccountId,
  selectCurrentAccountNftByAddress,
  selectCurrentAccountState,
  selectCurrentNetwork,
  selectIsCurrentAccountViewMode,
  selectIsFuturesDisabled,
  selectIsFuturesEnabled,
  selectIsHardwareAccount,
  selectIsOnRampAllowed,
  selectIsStakingDisabled,
  selectNetworkAccountIdWithChain,
  selectPerpsUnavailableReason,
  selectToken,
  selectTokenByMinterAddress,
} from '../../global/selectors';
import { callApi } from '../../api';
import { getIsSettingAvailable } from '../../components/settings/helpers/settingsAvailability';
import {
  getChainConfig,
  getEvmChains,
  getIsSupportedChain,
  getSupportedChains,
  VIEW_ACCOUNT_EVM_PARAM,
} from '../chain';
import { createChunkLoader } from '../chunkLoading';
import { fromDecimal } from '../decimals';
import { splitAttributionDeeplink } from '../installAttribution';
import { isValidAddress, isValidAddressOrDomain } from '../isValidAddress';
import { omitUndefined, unique } from '../iteratees';
import { getTranslation } from '../langProvider';
import { logDebug, logDebugError } from '../logs';
import { openMultisend } from '../openMultisend';
import { isSubproject, openUrl } from '../openUrl';
import { waitRender } from '../renderPromise';
import { waitFor, withTimeout } from '../schedulers';
import { getIsNewStakeAllowed } from '../staking';
import { resolveLegacyTokenIdentifier } from '../tokenIdMigration';
import { getIsNativeToken } from '../tokens';
import { isTelegramUrl } from '../url';
import { IS_ELECTRON } from '../windowEnvironment';
import {
  CHECKIN_URL,
  SELF_PROTOCOL,
  SELF_UNIVERSAL_URLS,
  TON_PROTOCOL,
  TONCOIN_TICKERS,
  TONCONNECT_PROTOCOL,
  TONCONNECT_PROTOCOL_SELF,
  TONCONNECT_UNIVERSAL_URL,
  WALLETCONNECT_DEEPLINK,
  WALLETCONNECT_PROTOCOL,
  WALLETCONNECT_UNIVERSAL_URLS,
} from './constants';
import { getFuturesTradeKind, parseFuturesTradeLink } from './futuresTrade';
import {
  findLinkTokens,
  getMarketTickers,
  type LinkToken,
  parseTokenActionPath,
  pickPreferredToken,
  type TokenAction,
} from './tokenAction';

const enum DeeplinkCommand {
  CheckinWithR = 'r',
  Swap = 'swap',
  BuyWithCrypto = 'buy-with-crypto',
  BuyWithCard = 'buy-with-card',
  SellOnCard = 'sell-on-card',
  Offramp = 'offramp',
  Stake = 'stake',
  Transfer = 'transfer',
  Send = 'send',
  Multisend = 'multisend',
  Explore = 'explore',
  Receive = 'receive',
  Fund = 'fund',
  View = 'view',
  Token = 'token',
  Transaction = 'tx',
  Nft = 'nft',
  NftCard = 'nft-card',
  Portfolio = 'portfolio',
  Market = 'market',
  Futures = 'futures',
  Agent = 'agent',
  News = 'news',
  Settings = 'settings',
}

const EXPLORER_ALLOWED_COMMANDS = new Set([
  DeeplinkCommand.View,
  DeeplinkCommand.Transaction,
  DeeplinkCommand.Nft,
  DeeplinkCommand.Portfolio,
  DeeplinkCommand.Token,
]);

const SETTINGS_SECTION_MAP: Record<string, SettingsState> = {
  appearance: SettingsState.Appearance,
  assets: SettingsState.Assets,
  language: SettingsState.Language,
  notifications: SettingsState.PushNotifications,
  dapps: SettingsState.Dapps,
  'wallet-versions': SettingsState.WalletVersions,
  disclaimer: SettingsState.Disclaimer,
  about: SettingsState.About,
  'hidden-nfts': SettingsState.HiddenNfts,
};

const LINK_TOKEN_PARAMS = ['token', 'in', 'out', 'asset'];

const VIEW_MODE_ALLOWED_COMMANDS = new Set([
  DeeplinkCommand.CheckinWithR,
  DeeplinkCommand.Explore,
  DeeplinkCommand.View,
  DeeplinkCommand.Token,
  DeeplinkCommand.Transaction,
  DeeplinkCommand.Nft,
  DeeplinkCommand.Portfolio,
  DeeplinkCommand.Market,
  DeeplinkCommand.Futures,
  DeeplinkCommand.Agent,
  DeeplinkCommand.News,
  DeeplinkCommand.Settings,
]);

// A ticket can open a trade before either the Futures screen or an operation banner has loaded its actions.
const loadPerpsTrade = createChunkLoader(() => import('../../global/actions/api/perpsTrade'));

const OPEN_IN_NATIVE_DELAY_MS = 2000;
const DATA_WAIT_INTERVAL = 100;
const DATA_WAIT_LIMIT = 10_000;
// A news item's `eventId`, a positive Int32
const AGENT_NEWS_EVENT_ID_REGEX = /^[1-9][0-9]{0,9}$/;
const MAX_AGENT_NEWS_EVENT_ID = 2147483647;

let urlAfterSignIn: string | undefined;
let linkAfterInit: { url: string; isFromInAppBrowser: boolean } | undefined;
let desktopSourceAfterInit: InstallAttributionCandidate | undefined;
let lastLinkId = 0;

export function processDeeplinkAfterSignIn() {
  if (!urlAfterSignIn) return;

  void processDeeplink(urlAfterSignIn);

  urlAfterSignIn = undefined;
}

export function processDeeplinkAfterInit() {
  const source = desktopSourceAfterInit;
  desktopSourceAfterInit = undefined;
  if (source && selectCanCaptureDesktopAttribution(getGlobal())) {
    void callApi('captureInstallAttribution', source).catch(() => {});
  }
  if (!linkAfterInit) return;

  const { url, isFromInAppBrowser } = linkAfterInit;
  linkAfterInit = undefined;

  void processDeeplink(url, isFromInAppBrowser);
}

// Local function from walletKit
// https://github.com/reown-com/reown-walletkit-js/blob/main/packages/walletkit/src/utils/pay.ts
function isPaymentLink(uri: string): boolean {
  const lower = uri.toLowerCase();
  return (
    lower.includes('pay.')
    || lower.includes('pay=')
    || lower.includes('pay_')
    || lower.includes('pay%2e') // encoded "pay."
    || lower.includes('pay%3d') // encoded "pay="
    || lower.includes('pay%5f') // encoded "pay_"
  );
}

export async function openDeeplinkOrUrl(
  url: string,
  { isFromInAppBrowser, ...urlOptions }: OpenUrlOptions & { isFromInAppBrowser?: boolean } = {},
) {
  if (
    isTonDeeplink(url)
    || isTronDeeplink(url)
    || isTonConnectDeeplink(url)
    || isWalletConnectDeeplink(url)
    || isPaymentLink(url)
    || isSelfDeeplink(url)
  ) {
    await processDeeplink(url, isFromInAppBrowser);
  } else {
    await openUrl(url, urlOptions);
  }
}

// Returns `true` if the link has been processed, ideally resulting to a UI action
export function processDeeplink(url: string, isFromInAppBrowser = false): Promise<boolean> {
  url = normalizeWalletConnectDeeplink(url);

  const global = getGlobal();

  if ((global as AnyLiteral).isInited === false) {
    // A get link has no navigation. Keep its first source independently of the queued wallet action.
    if (IS_ELECTRON && !IS_EXPLORER && !isFromInAppBrowser && isSelfDeeplink(url)
      && !getDappProtocolForDeeplink(url)) {
      const attribution = splitAttributionDeeplink(url, true);
      if (attribution.isGet) {
        desktopSourceAfterInit ??= attribution.candidate;
        return Promise.resolve(true);
      }
    }
    linkAfterInit = { url, isFromInAppBrowser };
    return Promise.resolve(true);
  }

  lastLinkId++;

  const maybeDappProtocol = getDappProtocolForDeeplink(url);
  if (!global.currentAccountId) {
    urlAfterSignIn = IS_ELECTRON && !maybeDappProtocol && isSelfDeeplink(url)
      ? splitAttributionDeeplink(url, true).url : url;
  }

  if (maybeDappProtocol) {
    return processDappConnectorDeeplink(maybeDappProtocol, url, isFromInAppBrowser);
  }

  if (isSelfDeeplink(url)) {
    return processSelfDeeplink(url, isFromInAppBrowser);
  }

  if (url.startsWith('tether:')) {
    return processTronTetherDeeplink(url).then((result) => result !== false);
  }

  if (url.startsWith('tron:')) {
    return processTronDeeplink(url).then((result) => result !== false);
  }

  return processTonDeeplink(url).then((result) => result !== false);
}

export function getDeeplinkFromLocation(): string | undefined {
  const { pathname, search } = window.location;
  // Remove leading slash from pathname to avoid double slashes in the deeplink
  const normalizedPathname = pathname.startsWith('/') ? pathname.slice(1) : pathname;
  const deeplinkPart = normalizedPathname + search;

  return deeplinkPart ? `${SELF_PROTOCOL}${deeplinkPart}` : undefined;
}

export function tryOpenNativeApp(fallbackUrl: string) {
  const deeplinkUrl = getDeeplinkFromLocation() || SELF_PROTOCOL;
  let pageHidden = false;

  function onHidden() {
    pageHidden = true;
  }

  function onVisibilityChange() {
    if (document.hidden) {
      onHidden();
    }
  }

  // `visibilitychange`: mobile app switch, tab switch, window minimize.
  // `blur`: desktop native app opens on top (tab stays "visible" but window loses focus).
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('blur', onHidden);

  window.location.href = deeplinkUrl;

  window.setTimeout(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('blur', onHidden);

    if (!pageHidden) {
      window.open(fallbackUrl, '_blank');
    }
  }, OPEN_IN_NATIVE_DELAY_MS);
}

export function isTonDeeplink(url: string) {
  return url.startsWith(TON_PROTOCOL);
}

export function isTronDeeplink(url: string) {
  return url.startsWith('tron:') || url.startsWith('tether:');
}

type DeeplinkOpenResult = boolean | 'handledWithoutOpening';

/** A link that can wait for data, up to `DATA_WAIT_LIMIT` in all */
interface WaitingLink {
  /** Gives `false` once a newer link comes or the wallet or the network changes: the link then opens nothing */
  checkIsCurrent: () => boolean;
  waitFor: (checkIsReady: () => boolean) => Promise<boolean>;
  waitForCatalog: () => Promise<boolean>;
}

// Generic handler for transfer deeplinks
async function processTransferDeeplink(
  parse: (global: GlobalState) =>
    (NonNullable<ActionPayloads['startTransfer']> & { error?: string }) | undefined,
): Promise<DeeplinkOpenResult> {
  await waitRender();

  const actions = getActions();
  const global = getGlobal();
  const currentAccountId = selectCurrentAccountId(global);
  if (!currentAccountId) return false;

  if (selectIsCurrentAccountViewMode(global)) {
    actions.showError({ error: '$action_not_available_view_mode' });
    return false;
  }

  const startTransferParams = parse(global);

  if (!startTransferParams) {
    return false;
  }

  if ('error' in startTransferParams) {
    actions.showError({ error: startTransferParams.error });
    return 'handledWithoutOpening';
  }

  actions.startTransfer({
    ...startTransferParams,
    shouldRequireFreshAuth: true,
  });

  return true;
}

async function processTonDeeplink(url: string): Promise<DeeplinkOpenResult> {
  if (selectIsCurrentAccountViewMode(getGlobal())) {
    getActions().showError({ error: '$action_not_available_view_mode' });
    return false;
  }

  // Trying to open the transfer modal from a widget using a deeplink
  if (url === 'ton://transfer') {
    getActions().startTransfer({ shouldRequireFreshAuth: true });

    return true;
  }

  return processTransferDeeplink((global) => parseTonDeeplink(url, global));
}

async function processTronDeeplink(url: string): Promise<DeeplinkOpenResult> {
  return processTransferDeeplink((global) => parseTronDeeplinkForTrx(url, global));
}

async function processTronTetherDeeplink(url: string): Promise<DeeplinkOpenResult> {
  return processTransferDeeplink((global) => parseTronTetherDeeplink(url, global));
}

// Handles mtw://send/{chain}:{address}?amount=...&token=...&text=... and mtw://send/{chain}:{ticker}
async function processSendDeeplink(
  pathname: string,
  searchParams: URLSearchParams,
  link: WaitingLink,
): Promise<DeeplinkOpenResult> {
  const pathParts = pathname.split('/').filter(Boolean);
  // pathParts[0] = "send", pathParts[1] = "{chain}:{address}" or "{chain}:{ticker}"
  const target = pathParts[1] && decodeURIComponent(pathParts[1]);

  if (!target) {
    // mtw://send with no address - open empty transfer modal
    getActions().startTransfer({ shouldRequireFreshAuth: true });
    return true;
  }

  const colonIndex = target.indexOf(':');
  if (colonIndex === -1) {
    getActions().showError({ error: '$unsupported_deeplink_parameter' });
    return false;
  }

  const chain = target.slice(0, colonIndex).toLowerCase() as ApiChain;
  const toAddress = target.slice(colonIndex + 1);

  if (!getIsSupportedChain(chain)) {
    getActions().showError({ error: '$unsupported_chain' });
    return false;
  }

  if (toAddress && !isValidAddressOrDomain(toAddress, chain)) return openTokenSend(target, link);

  // Coins sent to the contract of a token are lost, so a bare link to it names the token
  if (!searchParams.size && isValidAddress(toAddress, chain)) {
    const checkIsOtherSendOpen = buildOtherSendCheck();
    const token = await loadLinkToken(target, link);
    if (!link.checkIsCurrent() || checkIsOtherSendOpen()) return 'handledWithoutOpening';

    if (token?.tokenId === resolveLegacyTokenIdentifier(`${chain}:${toAddress}`)) {
      return openTokenSend(target, link);
    }
  }

  return processTransferDeeplink((global) => parseSendDeeplink(chain, toAddress, searchParams, global));
}

function parseSendDeeplink(
  chain: ApiChain,
  toAddress: string,
  searchParams: URLSearchParams,
  global: GlobalState,
) {
  const { nativeToken } = getChainConfig(chain);
  const verifiedAddress = isValidAddressOrDomain(toAddress, chain) ? toAddress : undefined;

  const amount = searchParams.get('amount') ?? undefined;
  const comment = searchParams.get('text') ?? undefined;
  const binPayload = searchParams.get('bin') ?? undefined;
  const tokenIdParam = searchParams.get('token') ?? undefined;
  const stateInit = searchParams.get('init') ?? searchParams.get('stateInit') ?? undefined;
  const exp = searchParams.get('exp') ?? undefined;

  const transferParams: NonNullable<ActionPayloads['startTransfer']> & { error?: string } = {
    toAddress: verifiedAddress,
    tokenId: nativeToken.tokenId,
    amount: amount ? parseBigInt(amount) : undefined,
    comment,
    binPayload: binPayload ? replaceAllSpacesWithPlus(binPayload) : undefined,
    stateInit: stateInit ? replaceAllSpacesWithPlus(stateInit) : undefined,
  };

  if (comment && binPayload) {
    transferParams.error = '$transfer_text_and_bin_exclusive';
  }

  if (tokenIdParam) {
    const tokenInfo = global.tokenInfo.byTokenId[tokenIdParam];
    if (!tokenInfo) {
      transferParams.error = '$unknown_token_address';
    } else {
      const accountToken = selectAccountTokenByTokenId(global, tokenIdParam);
      if (!accountToken) {
        transferParams.error = '$dont_have_required_token';
      } else {
        transferParams.tokenId = tokenIdParam;
      }
    }
  }

  if (exp && Math.floor(Date.now() / 1000) > Number(exp)) {
    transferParams.error = '$transfer_link_expired';
  }

  return omitUndefined(transferParams);
}

/**
 * Parses a TON deeplink and checks whether the transfer can be initiated.
 * Returns `undefined` if the URL is not a TON deeplink.
 * If there is `error` in the result, there is a problem with the deeplink (the string is to translate via `lang`).
 * Otherwise, returned the parsed transfer parameters.
 */
export function parseTonDeeplink(url: string, global: GlobalState) {
  const params = rawParseTonDeeplink(url);
  if (!params) return undefined;

  if (params.hasUnsupportedParams) {
    return {
      error: '$unsupported_deeplink_parameter',
    };
  }

  const {
    toAddress,
    amount,
    comment,
    binPayload,
    jettonAddress,
    nftAddress,
    stateInit,
    exp,
  } = params;

  const verifiedAddress = isValidAddressOrDomain(toAddress, 'ton') ? toAddress : undefined;

  const transferParams: NonNullable<ActionPayloads['startTransfer']> & { error?: string } = {
    toAddress: verifiedAddress,
    tokenId: TONCOIN.tokenId,
    amount,
    comment,
    binPayload,
    stateInit,
  };

  // Check if both text and bin parameters are provided (mutually exclusive)
  if (comment && binPayload) {
    transferParams.error = '$transfer_text_and_bin_exclusive';
  }

  if (jettonAddress) {
    const globalToken = jettonAddress
      ? selectTokenByMinterAddress(global, jettonAddress)
      : undefined;

    if (!globalToken) {
      transferParams.error = '$unknown_token_address';
    } else {
      const accountToken = selectAccountTokenByTokenId(global, globalToken.tokenId);

      if (!accountToken) {
        transferParams.error = '$dont_have_required_token';
      } else {
        transferParams.tokenId = globalToken.tokenId;
      }
    }
  }

  if (nftAddress) {
    const accountNft = selectCurrentAccountNftByAddress(global, nftAddress);

    if (!accountNft) {
      transferParams.error = '$dont_have_required_nft';
    } else {
      transferParams.nfts = [accountNft];
    }
  }

  if (exp && Math.floor(Date.now() / 1000) > exp) {
    transferParams.error = '$transfer_link_expired';
  }

  return omitUndefined(transferParams);
}

function parseTronDeeplink(
  url: string,
  global: GlobalState,
  getTokenId: (global: GlobalState) => string | undefined,
  decimals: number,
) {
  const params = rawParseTronDeeplink(url);
  if (!params) return undefined;

  const {
    toAddress, amount, hasUnsupportedParams,
  } = params;

  const verifiedAddress = isValidAddressOrDomain(toAddress, 'tron') ? toAddress : undefined;
  const tokenId = getTokenId(global);

  const transferParams: NonNullable<ActionPayloads['startTransfer']> & { error?: string } = {
    toAddress: verifiedAddress,
    tokenId,
    amount: amount ? fromDecimal(amount, decimals) : undefined,
  };

  if (hasUnsupportedParams) {
    transferParams.error = '$unsupported_deeplink_parameter';
  }

  return omitUndefined(transferParams);
}

function parseTronDeeplinkForTrx(url: string, global: GlobalState) {
  return parseTronDeeplink(url, global, () => TRX.tokenId, TRX.decimals);
}

function parseTronTetherDeeplink(url: string, global: GlobalState) {
  const { isTestnet } = global.settings;
  const network: ApiNetwork = isTestnet ? 'testnet' : 'mainnet';
  const { usdtTokenId } = getChainConfig('tron');
  const getTokenId = () => usdtTokenId[network];

  return parseTronDeeplink(url, global, getTokenId, TRC20_USDT_MAINNET.decimals);
}

function rawParseTronDeeplink(value: string) {
  try {
    const withoutScheme = value.replace(/^(tron|tether):/, '');
    const [addressPart, queryPart] = withoutScheme.split('?');
    const toAddress = addressPart ?? '';

    const searchParams = new URLSearchParams(queryPart ?? '');
    const amount = searchParams.get('amount') ?? undefined;

    const urlParams = Array.from(searchParams.keys());
    const hasUnsupportedParams = urlParams.some((param) => param !== 'amount');

    return {
      toAddress,
      amount,
      hasUnsupportedParams,
    };
  } catch (err) {
    return undefined;
  }
}

function rawParseTonDeeplink(value: string) {
  if (typeof value !== 'string' || !isTonDeeplink(value) || !value.includes('/transfer/')) {
    return undefined;
  }

  try {
    // In some browsers URL module may handle non-standard protocols incorrectly
    const adaptedDeeplink = value.replace(TON_PROTOCOL, 'https://');
    const url = new URL(adaptedDeeplink);

    const toAddress = url.pathname.replace(/\//g, '');
    const amount = getDeeplinkSearchParam(url, 'amount');
    const comment = getDeeplinkSearchParam(url, 'text');
    const binPayload = getDeeplinkSearchParam(url, 'bin');
    const jettonAddress = getDeeplinkSearchParam(url, 'jetton');
    const nftAddress = getDeeplinkSearchParam(url, 'nft');
    const stateInit = getDeeplinkSearchParam(url, 'init') || getDeeplinkSearchParam(url, 'stateInit');
    const exp = getDeeplinkSearchParam(url, 'exp');

    // Check for unsupported parameters
    const supportedParams = new Set(['amount', 'text', 'bin', 'jetton', 'nft', 'init', 'stateInit', 'exp']);
    const urlParams = Array.from(url.searchParams.keys());
    const hasUnsupportedParams = urlParams.some((param) => !supportedParams.has(param));

    return {
      hasUnsupportedParams,
      toAddress,
      amount: amount ? parseBigInt(amount) : undefined,
      comment,
      jettonAddress,
      nftAddress,
      binPayload: binPayload ? replaceAllSpacesWithPlus(binPayload) : undefined,
      stateInit: stateInit ? replaceAllSpacesWithPlus(stateInit) : undefined,
      exp: exp ? Number(exp) : undefined,
    };
  } catch (err) {
    return undefined;
  }
}

function isTonConnectDeeplink(url: string) {
  return url.startsWith(TONCONNECT_PROTOCOL)
    || url.startsWith(TONCONNECT_PROTOCOL_SELF)
    || omitProtocol(url).startsWith(omitProtocol(TONCONNECT_UNIVERSAL_URL));
}

function isWalletConnectDeeplink(url: string) {
  return url.startsWith(WALLETCONNECT_PROTOCOL)
    || url.startsWith(WALLETCONNECT_DEEPLINK)
    || url.startsWith(`${SELF_PROTOCOL}wc?`)
    || url.startsWith('https://walletconnect.com/wc')
    || WALLETCONNECT_UNIVERSAL_URLS.some((prefix) => url.startsWith(prefix));
}

function normalizeWalletConnectDeeplink(url: string): string {
  if (url.startsWith(WALLETCONNECT_PROTOCOL)) {
    return url;
  }

  if (!isWalletConnectDeeplink(url)) {
    return url;
  }

  return extractWalletConnectPairingUri(url) ?? url;
}

function extractWalletConnectPairingUri(url: string): string | undefined {
  try {
    const { search } = new URL(url);
    const encodedQuery = search.startsWith('?') ? search.slice(1) : search;
    const encodedUri = extractWalletConnectUriQueryValue(encodedQuery);
    if (encodedUri) {
      const requestLink = decodeURIComponent(encodedUri);
      if (requestLink.toLowerCase().startsWith(WALLETCONNECT_PROTOCOL)) {
        return requestLink;
      }
    }

    const requestLink = new URL(url).searchParams.get('uri');
    if (requestLink?.toLowerCase().startsWith(WALLETCONNECT_PROTOCOL)) {
      return requestLink;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

function extractWalletConnectUriQueryValue(encodedQuery: string): string | undefined {
  if (encodedQuery.startsWith('uri=')) {
    return encodedQuery.slice('uri='.length);
  }

  const uriParamIndex = encodedQuery.indexOf('&uri=');
  if (uriParamIndex >= 0) {
    return encodedQuery.slice(uriParamIndex + '&uri='.length);
  }

  return undefined;
}

function getDappProtocolForDeeplink(url: string) {
  switch (true) {
    case isTonConnectDeeplink(url): {
      return DappProtocolType.TonConnect;
    }
    case isWalletConnectDeeplink(url):
    case isPaymentLink(url): {
      return DappProtocolType.WalletConnect;
    }
    default:
      return undefined;
  }
}

// Returns `true` if the link has been processed, ideally resulting to a UI action
async function processDappConnectorDeeplink(
  protocol: DappProtocolType,
  url: string,
  isFromInAppBrowser = false,
): Promise<boolean> {
  if (!getDappProtocolForDeeplink(url)) {
    return false;
  }

  if (selectIsCurrentAccountViewMode(getGlobal())) {
    getActions().showError({ error: '$action_not_available_view_mode' });
    return false;
  }

  // The wallet shows feedback via the request modal itself: connect/sign/send each open their skeleton on
  // `dappLoading`, and an SSE wake speculatively opens the Send skeleton while waiting for the request event.
  const returnUrl = await callApi(`${protocol}_handleDeepLink`,
    url,
    isFromInAppBrowser,
  );

  if (returnUrl) {
    void openUrl(returnUrl, { isExternal: !isFromInAppBrowser });
  }

  return true;
}

export function isSelfDeeplink(url: string) {
  url = forceHttpsProtocol(url);

  return url.startsWith(SELF_PROTOCOL)
    || getIsSelfUniversalUrl(url)
    || getIsAgentNewsShareUrl(url);
}

// The text prefix keeps the scheme and host spelling the conversions below expect; the origin rules out lookalike
// hosts such as `my.tt.example.com`
function getIsSelfUniversalUrl(url: string) {
  if (!SELF_UNIVERSAL_URLS.some((u) => url.startsWith(u))) return false;

  try {
    return SELF_UNIVERSAL_URLS.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

// News is shared on the short-link host in every flavor, which is not a self host in all of them
function getIsAgentNewsShareUrl(url: string) {
  try {
    const { origin, pathname, searchParams } = new URL(url);
    return origin === SELF_UNIVERSAL_HOST_URL && (
      (pathname === `/${DeeplinkCommand.Agent}` && searchParams.has('news'))
      || parseNewsPath(pathname) !== undefined
    );
  } catch {
    return false;
  }
}

// Returns `true` if the link has been processed, ideally resulting to a UI action
export async function processSelfDeeplink(deeplink: string, isFromInAppBrowser = false): Promise<boolean> {
  if (!isSelfDeeplink(deeplink)) return false;

  const attribution = splitAttributionDeeplink(deeplink, IS_ELECTRON);
  const canCapture = !IS_EXTENSION && (!IS_ELECTRON || (!isFromInAppBrowser
    && selectCanCaptureDesktopAttribution(getGlobal())));
  const result = attribution.isGet ? !IS_EXPLORER
    : await openSelfDeeplink(attribution.url, isFromInAppBrowser);
  if (result === true && attribution.candidate && canCapture
    && (!IS_ELECTRON || selectCanCaptureDesktopAttribution(getGlobal()))) {
    void callApi('captureInstallAttribution', attribution.candidate).catch(() => {});
  }
  return result !== false;
}

// Some rejected commands historically return true after displaying an error. Keep that public
// behavior separate from whether navigation actually opened, which permits attribution capture.
async function openSelfDeeplink(
  deeplink: string, isFromInAppBrowser: boolean,
): Promise<DeeplinkOpenResult> {
  const linkId = ++lastLinkId;

  try {
    deeplink = convertSelfDeeplinkToSelfUrl(deeplink);

    const { pathname, searchParams, hash } = new URL(deeplink);
    const tokenAction = parseTokenActionPath(pathname);
    // `token/{token}/{action}` is as restricted as the action it opens
    const command = tokenAction?.action ?? pathname.split('/').find(Boolean);
    const actions = getActions();
    // The aliases of the legacy token IDs of the link are read before the state is taken, so the checks and actions
    // below see the account and the network of the moment they run
    const tokenAliases = await loadLegacyTokenAliasesFor(getLinkTokenIdentifiers(command, pathname, searchParams));
    const global = getGlobal();
    for (const key of LINK_TOKEN_PARAMS) {
      const value = searchParams.get(key);
      if (value) searchParams.set(key, resolveCachedTokenIdentifier(value, global, tokenAliases));
    }
    const { isTestnet } = global.settings;
    const currentNetwork: ApiNetwork = isTestnet ? 'testnet' : 'mainnet';
    const isLedger = selectIsHardwareAccount(global);

    const futuresTradeKind = getFuturesTradeKind(pathname);
    logDebug('Processing deeplink', futuresTradeKind ? command : deeplink);

    // In explorer mode, only allow `View`, `Nft`, `Portfolio`, `Transaction` and `Token` commands
    if (IS_EXPLORER && !EXPLORER_ALLOWED_COMMANDS.has(command as DeeplinkCommand)) {
      actions.showError({ error: 'This action is not supported in explorer mode.' });
      return false;
    }

    // `openTokenFutures` checks the wallet itself, once it knows whether the app has Futures
    const isFuturesAction = tokenAction?.action === 'long' || tokenAction?.action === 'short';
    if (selectIsCurrentAccountViewMode(global)
      && !isFuturesAction && !VIEW_MODE_ALLOWED_COMMANDS.has(command as DeeplinkCommand)) {
      actions.showError({ error: '$action_not_available_view_mode' });
      return false;
    }

    const link = trackLink(linkId);
    if (tokenAction) return await openTokenAction(tokenAction.action, tokenAction.identifier, link);

    switch (command) {
      case DeeplinkCommand.Multisend: {
        if (pathname !== `/${DeeplinkCommand.Multisend}` || searchParams.size > 0 || hash) {
          actions.showError({ error: '$unsupported_deeplink_parameter' });
          return false;
        }
        await openMultisend();
        return true;
      }

      case DeeplinkCommand.CheckinWithR: {
        const r = pathname.match(/r\/(.*)$/)?.[1];
        const url = `${CHECKIN_URL}${r ? `?r=${r}` : ''}`;
        void openUrl(url);
        return true;
      }

      case DeeplinkCommand.Swap: {
        const refusal = getSwapRefusal(global);
        if (refusal) {
          actions.showError({ error: refusal });
          return 'handledWithoutOpening';
        } else {
          const rawIn = searchParams.get('in');
          const rawOut = searchParams.get('out');
          // On a cold start the swap token list holds only the built-in tokens until the backend list arrives
          const areTokensReady = await waitFor(() => {
            const { isLoaded, byTokenId } = getGlobal().swapTokenInfo;
            return Boolean(isLoaded || ((!rawIn || byTokenId[rawIn]) && (!rawOut || byTokenId[rawOut])));
          }, 100, 100);
          if (!areTokensReady) {
            actions.showError({ error: '$swap_service_unavailable' });
            return 'handledWithoutOpening';
          }

          const globalWithSwapTokens = getGlobal();
          // The backend list brings the metadata that resolves a legacy token ID outside the built-in map
          const linkTokenInId = rawIn && resolveCachedTokenIdentifier(rawIn, globalWithSwapTokens, tokenAliases);
          const linkTokenOutId = rawOut && resolveCachedTokenIdentifier(rawOut, globalWithSwapTokens, tokenAliases);
          const swapByTokenId = globalWithSwapTokens.swapTokenInfo.byTokenId;
          let tokenInId = (linkTokenInId && swapByTokenId?.[linkTokenInId])
            ? linkTokenInId
            : DEFAULT_SWAP_FIRST_TOKEN_ID;
          let tokenOutId = (linkTokenOutId && swapByTokenId?.[linkTokenOutId])
            ? linkTokenOutId
            : DEFAULT_SWAP_SECOND_TOKEN_ID;

          if (tokenInId === tokenOutId) {
            tokenInId = DEFAULT_SWAP_FIRST_TOKEN_ID;
            tokenOutId = DEFAULT_SWAP_SECOND_TOKEN_ID;
          }

          if ((linkTokenInId && tokenInId !== linkTokenInId) || (linkTokenOutId && tokenOutId !== linkTokenOutId)) {
            actions.showError({ error: '$unknown_swap_token' });
            return 'handledWithoutOpening';
          }

          const amountIn = searchParams.get('amount');
          const amountOut = searchParams.get('amountOut');
          const validDecimal = (value: string | null): value is string => Boolean(value
            && /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u.test(value) && /[1-9]/u.test(value));
          actions.startSwap({
            tokenInId,
            tokenOutId,
            amountIn: validDecimal(amountOut) ? undefined : validDecimal(amountIn) ? amountIn : DEFAULT_SWAP_AMOUNT,
          });
          if (validDecimal(amountOut)) {
            actions.setSwapAmountOut({ amount: amountOut });
          }
        }
        return true;
      }

      case DeeplinkCommand.BuyWithCrypto: {
        const refusal = getSwapRefusal(global);
        if (refusal) {
          actions.showError({ error: refusal });
          return 'handledWithoutOpening';
        } else {
          actions.startSwap({
            tokenInId: searchParams.get('in') || undefined,
            tokenOutId: searchParams.get('out') || TONCOIN.tokenId,
            amountIn: toNumberOrEmptyString(searchParams.get('amount')) || undefined,
          });
        }
        return true;
      }

      case DeeplinkCommand.BuyWithCard: {
        if ([...searchParams.keys()].some((key) => !['chain', 'provider'].includes(key))
          || searchParams.getAll('chain').length > 1 || searchParams.getAll('provider').length > 1) {
          return 'handledWithoutOpening';
        }
        const requestedChain = searchParams.get('chain');
        const chain = requestedChain ?? 'ton';
        const provider = searchParams.get('provider') ?? undefined;
        if (!getIsSupportedChain(chain)
          || (provider !== undefined && provider !== 'moonpay' && provider !== 'avanchange')) {
          return 'handledWithoutOpening';
        }
        if (isTestnet) {
          actions.showError({ error: 'Buying with card is not supported in Testnet.' });
          return 'handledWithoutOpening';
        } else {
          const global = getGlobal();
          if (!selectIsOnRampAllowed(global, chain, provider)
            || !selectCurrentAccount(global)?.byChain[chain]?.address) return 'handledWithoutOpening';
          actions.openOnRampWidgetModal({ chain, ...(provider ? { provider } : {}) });
        }
        return true;
      }

      case DeeplinkCommand.SellOnCard: {
        if (isTestnet) {
          actions.showError({ error: 'Selling to card is not supported in Testnet.' });
          return 'handledWithoutOpening';
        } else {
          actions.openOffRampWidgetModal();
        }
        return true;
      }

      case DeeplinkCommand.Offramp: {
        if (isFromInAppBrowser) {
          actions.showError({ error: '$unsupported_deeplink_parameter' });
          return 'handledWithoutOpening';
        }

        const transactionId = searchParams.get('transactionId') ?? undefined;
        const baseCurrencyCode = searchParams.get('baseCurrencyCode') ?? undefined;
        const baseCurrencyAmount = searchParams.get('baseCurrencyAmount') ?? undefined;
        const depositWalletAddress = searchParams.get('depositWalletAddress') ?? undefined;
        const depositWalletAddressTag = searchParams.get('depositWalletAddressTag') ?? undefined;

        logDebug('Processing offramp deeplink', {
          transactionId,
          baseCurrencyCode,
          baseCurrencyAmount,
          depositWalletAddress,
          depositWalletAddressTag,
        });

        if (!depositWalletAddress) {
          actions.showError({ error: '$missing_offramp_deposit_address' });
          return false;
        }

        const mapping = getOfframpTokenMapping(baseCurrencyCode, global, tokenAliases);

        if (!mapping) {
          actions.showError({ error: '$unsupported_deeplink_parameter' });
          return false;
        }

        // A domain would show on Confirm as the recipient's name, which a link must not choose
        if (!isValidAddress(depositWalletAddress, mapping.chain)) {
          actions.showError({ error: '$unsupported_deeplink_parameter' });
          return false;
        }

        let amount: bigint | undefined;

        if (baseCurrencyAmount) {
          try {
            const tokenInfo = global.tokenInfo.byTokenId[mapping.tokenId];
            const decimals = tokenInfo?.decimals;

            if (decimals !== undefined) {
              amount = fromDecimal(baseCurrencyAmount, decimals);
            }
          } catch (err) {
            logDebugError('processSelfDeeplinkOfframpAmount', err);
          }
        }

        actions.startTransfer({
          tokenId: mapping.tokenId,
          toAddress: depositWalletAddress,
          comment: depositWalletAddressTag ?? undefined,
          amount,
          isTransferReadonly: true,
          isOfframp: true,
          shouldRequireFreshAuth: true,
        });

        return true;
      }

      case DeeplinkCommand.Stake: {
        if (isTestnet) {
          actions.showError({ error: 'Staking is not supported in Testnet.' });
          return 'handledWithoutOpening';
        }

        const productId = searchParams.get('product') ?? undefined;
        const tokenId = searchParams.get('asset') ?? undefined;
        const amountValue = searchParams.get('amount') ?? undefined;
        if (!productId && !tokenId && !amountValue) {
          actions.startStaking();
          return true;
        }
        const token = tokenId ? global.tokenInfo.byTokenId[tokenId] : undefined;
        if (
          !productId
          || !tokenId
          || !token
          || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(productId)
        ) {
          actions.showError({ error: '$unsupported_deeplink_parameter' });
          return 'handledWithoutOpening';
        }

        let initialAmount: bigint | 'all' | undefined;
        if (amountValue === 'all') {
          initialAmount = 'all';
        } else if (amountValue !== undefined) {
          const match = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/u.exec(amountValue);
          if (!match || (match[1]?.length ?? 0) > token.decimals) {
            actions.showError({ error: '$unsupported_deeplink_parameter' });
            return 'handledWithoutOpening';
          }
          try {
            initialAmount = fromDecimal(amountValue, token.decimals);
          } catch {
            actions.showError({ error: '$unsupported_deeplink_parameter' });
            return 'handledWithoutOpening';
          }
          if (initialAmount <= 0n) {
            actions.showError({ error: '$unsupported_deeplink_parameter' });
            return 'handledWithoutOpening';
          }
        }
        actions.startStaking({
          stakingId: productId,
          tokenId,
          ...(initialAmount !== undefined ? { initialAmount } : {}),
        });
        return true;
      }

      case DeeplinkCommand.Transfer: {
        return await processTonDeeplink(convertSelfUrlToTonDeeplink(deeplink));
      }

      case DeeplinkCommand.Send: {
        return await processSendDeeplink(pathname, searchParams, link);
      }

      case DeeplinkCommand.Explore: {
        actions.closeSettings();
        actions.openExplore();
        actions.setActiveContentTab({ tab: ContentTab.Explore });

        const host = pathname.split('/').filter(Boolean)[1];
        // Without an account the link runs again after the sign-in, which opens the site. A temporary view account
        // opens the site now, so the sign-in that follows the view does not run the link again.
        if (host && selectCurrentAccountId(getGlobal())) {
          urlAfterSignIn = undefined;
          const hostWithProtocol = `http${!host.startsWith('localhost:') ? 's' : ''}://${host}`;
          let matchingUrl = isSubproject(hostWithProtocol)
            ? hostWithProtocol
            : findExploreSiteUrlByHost(getGlobal().exploreData?.sites, host);
          if (!matchingUrl) {
            matchingUrl = findExploreSiteUrlByHost((await reloadExploreCatalog())?.sites, host);
          }

          if (matchingUrl) {
            void openUrl(matchingUrl);
          }
        }

        return true;
      }

      case DeeplinkCommand.Receive:
      case DeeplinkCommand.Fund: {
        actions.openReceiveModal();
        return true;
      }

      case DeeplinkCommand.View: {
        const addressByChain: Partial<Record<ApiChain, string>> = {};
        const chains = getSupportedChains();
        const evmAddress = searchParams.get(VIEW_ACCOUNT_EVM_PARAM);

        chains.forEach((chain) => {
          const address = searchParams.get(chain);
          if (address && isValidAddressOrDomain(address, chain)) {
            addressByChain[chain] = address;
          }
        });

        if (evmAddress && isValidAddressOrDomain(evmAddress, 'ethereum')) {
          getEvmChains().forEach((chain) => {
            addressByChain[chain] ??= evmAddress;
          });
        }

        if (!Object.keys(addressByChain).length) {
          actions.showError({ error: '$no_valid_view_addresses' });
          return false;
        }

        ensureNetwork(searchParams, currentNetwork);

        actions.openTemporaryViewAccount({ addressByChain });
        return true;
      }

      case DeeplinkCommand.Token: {
        const pathParts = pathname.split('/').filter(Boolean);

        if (pathParts.length < 2) {
          return false;
        }

        let identifier: string | undefined;

        if (pathParts.length === 2) {
          // Format: mtw://token/{tokenId}, mtw://token/{ticker} or mtw://token/{chain}:{ticker}. A legacy ID, such as
          // `arb`, goes before a ticker.
          identifier = resolveCachedTokenIdentifier(decodeURIComponent(pathParts[1]), global, tokenAliases);
        } else if (pathParts.length === 3) {
          // Format: mtw://token/{chain}/{tokenAddress}
          const chain = pathParts[1];
          const tokenAddress = pathParts[2];

          identifier = await callApi('buildTokenId', chain as ApiChain, tokenAddress);
        }

        const network = getLinkNetwork(searchParams);
        const token = identifier ? await loadLinkToken(identifier, link, network) : undefined;
        if (!link.checkIsCurrent()) return 'handledWithoutOpening';

        if (!token) {
          actions.showError({ error: '$unknown_token_address' });
          return false;
        }

        const { tokenId, chain } = token;
        const isOtherNetwork = network !== currentNetwork;
        const canShowInCurrentAccount = !isOtherNetwork && Boolean(selectCurrentAccount(global)?.byChain[chain]);
        // A wallet without the token chain can't hold the token, so the link looks for the first wallet of its
        // network with that chain
        const ownAccountId = !canShowInCurrentAccount && !IS_EXPLORER
          ? selectNetworkAccountIdWithChain(global, network, chain)
          : undefined;

        if (ownAccountId) {
          actions.switchAccount({ accountId: ownAccountId, newNetwork: network });
          // The token screen belongs to the account state, and `switchAccount` changes the account only after
          // activating it
          if (!await waitFor(() => selectCurrentAccountId(getGlobal()) === ownAccountId, 100, 100)) return false;
        } else if (!canShowInCurrentAccount && (IS_EXPLORER || isOtherNetwork)) {
          // The link carries no wallet address, so the token opens in a view account without addresses
          ensureNetwork(searchParams, currentNetwork);
          actions.openTemporaryViewAccount({ addressByChain: {}, tokenId });
          return true;
        }

        actions.showTokenActivity({ tokenId });
        return true;
      }

      case DeeplinkCommand.Transaction: {
        // Format: mtw://tx/{chain}/{txId}
        const pathParts = pathname.split('/');

        if (pathParts.length < 3) {
          return false;
        }

        const [, , chainPart, ...txIdParts] = pathParts;
        const txId = decodeURIComponent(txIdParts.join('/'));
        const chain = chainPart as ApiChain;

        if (!chain || !txId) {
          return false;
        }

        if (!getSupportedChains().includes(chain)) {
          actions.showError({ error: '$unsupported_chain' });
          return false;
        }

        const { network } = ensureNetwork(searchParams, currentNetwork);
        const shouldOpenViewAccount = IS_EXPLORER || network !== currentNetwork;

        const activities = await callApi('fetchTransactionById', {
          chain,
          network,
          txId,
          walletAddress: '',
        });

        if (!activities?.length) {
          actions.showError({ error: '$transaction_not_found' });
          return 'handledWithoutOpening';
        }

        // The link does not say whose transaction it is, so the API finds the wallet and returns its activities,
        // with `isIncoming` relative to that wallet. Its address is on the matching side of the activity. For
        // `nftTrade` `isIncoming` is the direction of the payment, while the addresses follow the NFT
        const [firstActivity] = activities;
        const isToWallet = firstActivity.kind === 'transaction'
          && (firstActivity.type === 'nftTrade' ? !firstActivity.isIncoming : firstActivity.isIncoming);
        const viewAddress = firstActivity.kind === 'perps'
          ? undefined
          : isToWallet
            ? firstActivity.toAddress
            : firstActivity.fromAddress;

        if (!viewAddress) {
          actions.showError({ error: '$could_not_determine_address' });
          return 'handledWithoutOpening';
        }

        if (shouldOpenViewAccount && !await openViewAccount(chain, viewAddress)) return false;

        // The wallet's history hides these activities too
        const { areTinyTransfersHidden } = global.settings;
        const shownActivities = activities.filter((activity) => (
          activity.kind !== 'transaction'
          || (!activity.shouldHide
            && !(areTinyTransfersHidden
              && getIsTinyOrScamTransaction(activity, global.tokenInfo.byTokenId[activity.tokenId])))
        ));

        // Pass activities to avoid duplicate API call
        actions.openTransactionInfo({
          txId,
          chain,
          activities: shownActivities.length ? shownActivities : activities,
        });
        return true;
      }

      case DeeplinkCommand.News: {
        const eventId = parseNewsPath(pathname);
        if (!eventId || searchParams.has('digest')) return false;

        actions.openAgentNewsDiscussion({ eventId });
        return true;
      }

      case DeeplinkCommand.Agent: {
        const newsEventId = parseAgentNewsEventId(searchParams);
        if (newsEventId !== undefined) {
          actions.openAgentNewsDiscussion({ eventId: newsEventId });
        } else {
          actions.switchToAgent();
        }
        return true;
      }

      case DeeplinkCommand.Settings: {
        const currentAccountId = selectCurrentAccountId(global);
        if (!currentAccountId) return false;

        const section = pathname.split('/').filter(Boolean)[1];

        if (!section) {
          actions.openSettings();
          return true;
        }

        const settingsState = SETTINGS_SECTION_MAP[section];
        if (settingsState === undefined) return false;

        const isViewMode = selectIsCurrentAccountViewMode(global);

        if (settingsState === SettingsState.Dapps && isViewMode) {
          return false;
        }

        if (settingsState === SettingsState.WalletVersions) {
          const account = selectCurrentAccount(global);
          const isAvailable = getIsSettingAvailable(SettingsState.WalletVersions, {
            accountType: account?.type,
            isTemporaryAccount: account?.isTemporary,
            hasWalletVersions: Boolean(global.walletVersions?.byId?.[currentAccountId]?.length),
          });
          if (!isAvailable) return false;
        }

        actions.openSettingsWithState({ state: settingsState });
        return true;
      }

      case DeeplinkCommand.Portfolio: {
        actions.switchToPortfolio();
        return true;
      }

      case DeeplinkCommand.Market: {
        actions.switchToMarket();
        return true;
      }

      case DeeplinkCommand.Futures: {
        if (futuresTradeKind) {
          const ticket = parseFuturesTradeLink(pathname, searchParams, hash);
          if (!ticket) {
            actions.showError({ error: '$unsupported_deeplink_parameter' });
            return false;
          }
          if (isTestnet || isLedger || !selectCanReadPerps(global) || selectIsCurrentAccountViewMode(global)) {
            actions.showError({ error: 'This action is no longer available.' });
            return false;
          }
          const { assetId, session, account } = ticket;
          const [accountId, tradeModule] = await Promise.all([
            callApi('resolveAgentV2FuturesAccount', session, account),
            loadPerpsTradeSafely(),
          ]);
          if (!tradeModule) {
            actions.showError({ error: 'Failed to Load' });
            return false;
          }
          if (!accountId || accountId !== selectCurrentAccountId(getGlobal())) {
            actions.showError({ error: 'This action is no longer available.' });
            return false;
          }
          if (ticket.kind === 'open') {
            const { side, collateralUsdc, leverage } = ticket;
            actions.startPerpsTrade({
              kind: 'open', assetId, side,
              prefill: {
                accountId, ...(collateralUsdc !== undefined && { collateralUsdc }),
                ...(leverage !== undefined && { leverage }),
              },
            });
          } else {
            actions.startPerpsTrade({ kind: ticket.kind, assetId, positionLink: { accountId, side: ticket.side } });
          }
          return true;
        }
        if (!selectIsFuturesEnabled(global)) {
          actions.switchToWallet();
          return true;
        }

        // Format: mtw://futures/{assetId}, where the asset id is URL-encoded. A malformed id throws here, before any
        // screen changes, so the link stays unhandled.
        const encodedAssetId = pathname.split('/').filter(Boolean)[1];
        const assetId = encodedAssetId && decodeURIComponent(encodedAssetId);

        actions.switchToFutures();
        if (assetId && selectCanReadPerps(global)) {
          actions.openFuturesMarket({ assetId });
        }
        return true;
      }

      case DeeplinkCommand.Nft: {
        // Format: mtw://nft/{nftAddress}
        const pathParts = pathname.split('/');
        const nftAddress = pathParts[2];

        if (!nftAddress) return false;

        const { network } = ensureNetwork(searchParams, currentNetwork);
        const shouldOpenViewAccount = IS_EXPLORER || network !== currentNetwork;

        const nft = await callApi('fetchNftByAddress', 'ton', network, nftAddress);

        if (!nft) {
          actions.showError({ error: '$nft_not_found' });
          return false;
        }

        if (shouldOpenViewAccount) {
          const ownerAddress = nft.ownerAddress;

          if (!ownerAddress) {
            actions.showError({ error: '$could_not_determine_address' });
            return false;
          }

          if (!await openViewAccount('ton', ownerAddress)) {
            return false;
          }
        }

        actions.openNftAttributesModal({ nft, withOwner: true });
        return true;
      }

      case DeeplinkCommand.NftCard: {
        actions.openMintCardModal();
        return true;
      }
    }
  } catch (err) {
    logDebugError('processSelfDeeplink', err);
  }

  return false;
}

async function openTokenAction(
  action: TokenAction, identifier: string, link: WaitingLink,
): Promise<DeeplinkOpenResult> {
  switch (action) {
    case 'send':
      return openTokenSend(identifier, link);
    case 'receive':
    case 'fund':
      return openTokenReceive(identifier, link);
    case 'buy':
    case 'sell':
    case 'swap':
      return openTokenTrade(action, identifier, link);
    case 'stake':
      return openTokenStaking(identifier, link);
    case 'long':
    case 'short':
      return openTokenFutures(action, identifier, link);
  }
}

async function openTokenSend(identifier: string, link: WaitingLink): Promise<DeeplinkOpenResult> {
  const actions = getActions();
  const checkIsOtherSendOpen = buildOtherSendCheck();
  const token = await loadLinkToken(identifier, link);
  if (token && selectCurrentAccount(getGlobal())?.byChain[token.chain]) {
    // The form opens with a native coin before any balance loads
    await link.waitFor(() => getAreBalancesLoaded() || (
      selectCurrentAccountState(getGlobal())?.balances
        ? Boolean(selectAccountTokenByTokenId(getGlobal(), token.tokenId))
        : getIsNativeToken(token.tokenId)
    ));
  }
  if (checkIsOtherSendOpen() || !link.checkIsCurrent()) return 'handledWithoutOpening';

  const global = getGlobal();
  const account = selectCurrentAccount(global);
  if (!account) return false;

  const isHeld = token && account.byChain[token.chain]
    && (!selectCurrentAccountState(global)?.balances || selectAccountTokenByTokenId(global, token.tokenId));
  if (!isHeld) {
    actions.showError({ error: token ? '$dont_have_required_token' : '$unknown_token_address' });
    return 'handledWithoutOpening';
  }

  actions.cancelTransfer({ shouldReset: true });
  actions.startTransfer({ tokenId: token.tokenId, shouldRequireFreshAuth: true });

  return true;
}

async function openTokenReceive(identifier: string, link: WaitingLink): Promise<DeeplinkOpenResult> {
  const actions = getActions();
  const token = await loadLinkToken(identifier, link);
  if (!link.checkIsCurrent()) return 'handledWithoutOpening';

  const account = selectCurrentAccount(getGlobal());
  if (!account) return false;

  if (!token || !account.byChain[token.chain]) {
    actions.showError({ error: token ? '$unsupported_chain' : '$unknown_token_address' });
    return 'handledWithoutOpening';
  }

  actions.openReceiveModal({ chain: token.chain });

  return true;
}

async function openTokenTrade(
  action: TradeDirection | 'swap', identifier: string, link: WaitingLink,
): Promise<DeeplinkOpenResult> {
  const actions = getActions();
  if (!selectCurrentAccountId(getGlobal())) return false;

  const refusal = getSwapRefusal(getGlobal());
  if (refusal) {
    actions.showError({ error: refusal });
    return 'handledWithoutOpening';
  }

  // The built-in catalogue is too short to tell which token a ticker names
  const isCatalogLoaded = await link.waitFor(() => Boolean(getGlobal().swapTokenInfo.isLoaded));
  if (!link.checkIsCurrent()) return 'handledWithoutOpening';

  if (!isCatalogLoaded) {
    actions.showError({ error: '$swap_service_unavailable' });
    return 'handledWithoutOpening';
  }

  const token = await pickByBalances(link, () => {
    const global = getGlobal();
    return findLinkTokens(global, identifier, Object.values(global.swapTokenInfo.byTokenId), { isCatalogLoaded: true });
  });
  if (!link.checkIsCurrent()) return 'handledWithoutOpening';

  if (!token || selectToken(getGlobal(), token.tokenId)?.type === 'lp_token') {
    actions.showError({ error: '$unknown_token_address' });
    return 'handledWithoutOpening';
  }

  const { tokenId } = token;
  if (action === 'swap') {
    actions.startTokenSwap({ tokenId });
  } else {
    actions.startTokenTrade({ tokenId, direction: action });
  }

  return true;
}

async function openTokenStaking(identifier: string, link: WaitingLink): Promise<DeeplinkOpenResult> {
  const actions = getActions();
  const accountId = selectCurrentAccountId(getGlobal());
  if (!accountId) return false;

  if (selectIsStakingDisabled(getGlobal())) {
    actions.showError({ error: 'Staking is not supported in Testnet.' });
    return 'handledWithoutOpening';
  }

  function findStakingToken() {
    const global = getGlobal();
    const tokens = selectAccountStakingStates(global, accountId!)
      .map(({ tokenId }) => selectToken(global, tokenId))
      .filter((token) => token && getIsNewStakeAllowed(token.tokenId));

    return findLinkTokens(global, identifier, unique(tokens), { isCatalogLoaded: true })[0];
  }

  // Until the staking states of the account load, it has only the default one
  await link.waitFor(() => Boolean(
    findStakingToken() || selectAccountState(getGlobal(), accountId)?.staking?.stateById,
  ));
  if (!link.checkIsCurrent()) return 'handledWithoutOpening';

  const token = findStakingToken();
  if (!token) {
    actions.showError({ error: '$unsupported_deeplink_parameter' });
    return 'handledWithoutOpening';
  }

  actions.startStaking({ tokenId: token.tokenId });

  return true;
}

async function openTokenFutures(
  side: ApiPerpsPositionSide, identifier: string, link: WaitingLink,
): Promise<DeeplinkOpenResult> {
  const actions = getActions();
  const hasChain = identifier.includes(':');
  const accountId = selectCurrentAccountId(getGlobal());
  if (!accountId) return false;

  // Until the backend config loads, the app does not know whether it has Futures
  const isConfigLoaded = await link.waitFor(
    () => selectIsFuturesEnabled(getGlobal()) || selectIsFuturesDisabled(getGlobal()),
  );
  if (!link.checkIsCurrent()) return 'handledWithoutOpening';

  if (selectIsFuturesDisabled(getGlobal())) {
    actions.switchToWallet();
    return true;
  }

  if (selectIsCurrentAccountViewMode(getGlobal())) {
    actions.showError({ error: '$action_not_available_view_mode' });
    return false;
  }

  const unavailableReason = isConfigLoaded ? selectPerpsUnavailableReason(getGlobal()) : 'PerpsUnavailable';
  if (unavailableReason) {
    actions.showError({ error: getTranslation(unavailableReason) });
    return 'handledWithoutOpening';
  }

  if (!getGlobal().perps.market) actions.loadPerpsMarket();
  const [isMarketReady, tradeModule, token] = await Promise.all([
    link.waitFor(() => Boolean(getGlobal().perps.market)),
    loadPerpsTradeSafely(),
    hasChain ? loadLinkToken(identifier, link) : undefined,
  ]);
  if (!link.checkIsCurrent()) return 'handledWithoutOpening';

  if (!isMarketReady || !tradeModule) {
    actions.showError({ error: getTranslation('PerpsUnavailable') });
    return 'handledWithoutOpening';
  }

  const ticker = hasChain ? token?.symbol : identifier;
  const market = ticker && findMarketByTickers(getGlobal().perps.market?.assets, getMarketTickers(ticker));
  if (!market) {
    actions.showError({ error: '$unsupported_deeplink_parameter' });
    return 'handledWithoutOpening';
  }

  actions.startPerpsTrade({ kind: 'open', assetId: market.id, side, prefill: { accountId } });

  return true;
}

function loadPerpsTradeSafely() {
  return loadPerpsTrade().catch((err) => logDebugError('loadPerpsTrade', err));
}

async function loadLinkToken(identifier: string, link: WaitingLink, network?: ApiNetwork) {
  let isCatalogLoaded = false;

  function findTokens() {
    const global = getGlobal();
    return findLinkTokens(
      global, identifier, Object.values(global.tokenInfo.byTokenId), { isCatalogLoaded, network },
    );
  }

  if (!findTokens().length) isCatalogLoaded = await link.waitForCatalog();

  return pickByBalances(link, findTokens);
}

async function pickByBalances<T extends LinkToken>(link: WaitingLink, findTokens: () => T[]) {
  if (findTokens().length > 1) await link.waitFor(getAreBalancesLoaded);

  return pickPreferredToken(getGlobal(), findTokens());
}

function getAreBalancesLoaded() {
  const global = getGlobal();
  const accountId = selectCurrentAccountId(global);

  return !accountId || Boolean(selectAccountState(global, accountId)?.isAppReady);
}

function trackLink(linkId: number): WaitingLink {
  const accountId = selectCurrentAccountId(getGlobal());
  const network = selectCurrentNetwork(getGlobal());
  const deadline = Date.now() + DATA_WAIT_LIMIT;

  function checkIsCurrent() {
    return linkId === lastLinkId
      && selectCurrentAccountId(getGlobal()) === accountId
      && selectCurrentNetwork(getGlobal()) === network;
  }

  return {
    checkIsCurrent,
    waitFor: (checkIsReady) => waitFor(
      () => !checkIsCurrent() || checkIsReady(),
      DATA_WAIT_INTERVAL,
      Math.ceil((deadline - Date.now()) / DATA_WAIT_INTERVAL),
    ),
    waitForCatalog: () => withTimeout(
      callApi('waitDataPreload').then(() => true), Math.max(deadline - Date.now(), 0), false,
    ),
  };
}

function buildOtherSendCheck() {
  const { state, startId } = getGlobal().currentTransfer;
  const isOpen = state !== TransferState.None;

  return () => {
    const current = getGlobal().currentTransfer;
    return current.state !== TransferState.None && (!isOpen || current.startId !== startId);
  };
}

function getSwapRefusal(global: GlobalState) {
  if (global.settings.isTestnet) return 'Swap is not supported in Testnet.';
  if (selectIsHardwareAccount(global)) return 'Swap is not yet supported by Ledger.';

  return undefined;
}

// A `digest` link is not a news item's, whatever its `news` says
function parseAgentNewsEventId(searchParams: URLSearchParams) {
  if (searchParams.has('digest')) return undefined;

  return parseNewsEventId(searchParams.get('news'));
}

export function parseNewsPath(pathname: string) {
  return pathname.startsWith('/news/') ? parseNewsEventId(pathname.slice('/news/'.length)) : undefined;
}

function parseNewsEventId(news: string | null) {
  if (!news || !AGENT_NEWS_EVENT_ID_REGEX.test(news)) return undefined;

  const eventId = Number(news);
  return eventId <= MAX_AGENT_NEWS_EVENT_ID ? eventId : undefined;
}

async function openViewAccount(
  chain: ApiChain,
  address: string,
): Promise<boolean> {
  const actions = getActions();
  let normalizedAddress: string | undefined;
  try {
    if (chain === 'ton') {
      const parsedAddress = Address.parse(address);
      if (parsedAddress) {
        normalizedAddress = parsedAddress.toRawString();
      }
    } else {
      normalizedAddress = address;
    }
  } catch (err: any) {
    actions.showError({ error: err.message || 'Unable to parse address' });
    logDebugError('openViewAccount', err);

    return false;
  }

  actions.openTemporaryViewAccount({ addressByChain: { [chain]: normalizedAddress } });

  const isReady = await waitFor(() => {
    const account = selectCurrentAccount(getGlobal());
    const currentAddress = account?.byChain[chain]?.address;
    if (!currentAddress) return false;

    return chain === 'ton'
      ? Address.parse(currentAddress).toRawString() === normalizedAddress
      : currentAddress === normalizedAddress;
  }, 100, 100);

  if (!isReady) {
    actions.showError({ error: 'Timed out waiting for account to be ready' });
  }

  return isReady;
}

function ensureNetwork(searchParams: URLSearchParams, currentNetwork: ApiNetwork) {
  const newNetwork = getLinkNetwork(searchParams);
  if (currentNetwork !== newNetwork) {
    getActions().changeNetwork({ network: newNetwork });
  }

  return {
    isTestnet: newNetwork === 'testnet',
    network: newNetwork,
  };
}

function getLinkNetwork(searchParams: URLSearchParams): ApiNetwork {
  return searchParams.get('testnet') === 'true' ? 'testnet' : 'mainnet';
}

/**
 * The token IDs that a self link names: its token parameters, the currency of an off-ramp and the token of
 * `token/{tokenId}`
 */
function getLinkTokenIdentifiers(command: string | undefined, pathname: string, searchParams: URLSearchParams) {
  const identifiers = LINK_TOKEN_PARAMS.map((key) => searchParams.get(key) ?? undefined);
  const offrampCode = searchParams.get('baseCurrencyCode')?.toLowerCase();
  if (command === DeeplinkCommand.Offramp && offrampCode && !TONCOIN_TICKERS.has(offrampCode)) {
    identifiers.push(offrampCode);
  }

  const pathParts = pathname.split('/').filter(Boolean);
  if (command === DeeplinkCommand.Token && pathParts.length === 2) {
    identifiers.push(decodeURIComponent(pathParts[1]));
  }

  return identifiers;
}

function getOfframpTokenMapping(
  baseCurrencyCode: string | undefined,
  global: GlobalState,
  tokenAliases: Record<string, string> | undefined,
) {
  if (!baseCurrencyCode) {
    return undefined;
  }

  const normalizedCode = baseCurrencyCode.toLowerCase();

  if (TONCOIN_TICKERS.has(normalizedCode)) {
    return {
      chain: 'ton' as ApiChain,
      tokenId: TONCOIN.tokenId,
    };
  }

  const tokenByTokenId = global.tokenInfo.byTokenId[resolveCachedTokenIdentifier(normalizedCode, global, tokenAliases)];
  if (tokenByTokenId) {
    return {
      chain: tokenByTokenId.chain,
      tokenId: tokenByTokenId.tokenId,
    };
  }

  return undefined;
}

/**
 * Parses a deeplink and checks whether the transfer can be initiated.
 * See `parseTonDeeplink` for information about the returned values.
 */
export function parseDeeplinkTransferParams(url: string, global: GlobalState) {
  if (isTonDeeplink(url) || isSelfDeeplink(url)) {
    let tonDeeplink = url;

    if (isSelfDeeplink(url)) {
      try {
        url = convertSelfDeeplinkToSelfUrl(url);
        const { pathname, searchParams } = new URL(url);
        const command = pathname.split('/').find(Boolean);

        if (command === DeeplinkCommand.Send) {
          const pathParts = pathname.split('/').filter(Boolean);
          const target = pathParts[1];
          if (!target) return undefined;
          const colonIndex = target.indexOf(':');
          if (colonIndex === -1) return undefined;
          const chain = target.slice(0, colonIndex) as ApiChain;
          if (!getIsSupportedChain(chain)) return undefined;
          const toAddress = target.slice(colonIndex + 1);
          return parseSendDeeplink(chain, toAddress, searchParams, global);
        }

        if (command === DeeplinkCommand.Transfer) {
          tonDeeplink = convertSelfUrlToTonDeeplink(url);
        }
      } catch (err) {
        logDebugError('parseDeeplinkTransferParams', err);
      }
    }

    return parseTonDeeplink(tonDeeplink, global);
  }

  if (url.startsWith('tron:')) {
    return parseTronDeeplinkForTrx(url, global);
  }

  if (url.startsWith('tether:')) {
    return parseTronTetherDeeplink(url, global);
  }

  return undefined;
}

function convertSelfDeeplinkToSelfUrl(deeplink: string) {
  if (deeplink.startsWith(SELF_PROTOCOL)) {
    return deeplink.replace(SELF_PROTOCOL, `${SELF_UNIVERSAL_URLS[0]}/`);
  }
  return deeplink;
}

function convertSelfUrlToTonDeeplink(deeplink: string) {
  deeplink = forceHttpsProtocol(deeplink);

  for (const selfUniversalUrl of SELF_UNIVERSAL_URLS) {
    if (deeplink.startsWith(selfUniversalUrl)) {
      return deeplink.replace(`${selfUniversalUrl}/`, TON_PROTOCOL);
    }
  }

  return deeplink;
}

function omitProtocol(url: string) {
  return url.replace(/^https?:\/\//, '');
}

function forceHttpsProtocol(url: string) {
  return url.replace(/^http:\/\//, 'https://');
}

function toNumberOrEmptyString(input?: string | null) {
  return String(Number(input) || '');
}

function replaceAllSpacesWithPlus(value: string) {
  return value.replace(/ /g, '+');
}

function getDeeplinkSearchParam(url: URL, param: string) {
  return url.searchParams.get(param) ?? undefined;
}

function parseBigInt(value: string): bigint | undefined {
  try {
    return BigInt(value);
  } catch {
    return undefined;
  }
}

function findExploreSiteUrlByHost(sites: ApiSite[] | undefined, host: string) {
  return sites?.find(({ url }) => {
    const siteHost = isTelegramUrl(url)
      ? new URL(url).pathname.split('/').filter(Boolean)[0]
      : new URL(url).hostname;

    return siteHost === host;
  })?.url;
}
