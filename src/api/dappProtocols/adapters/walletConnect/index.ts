/**
 * WalletConnect v2 Protocol Adapter
 *
 * Implements DappProtocolAdapter for WalletConnect v2 protocol
 * and adaptation for injected protocols (StandardWallet, EIP-6963).
 * Provides connectivity for EVM chains (Ethereum, Polygon, etc.),
 * Solana, and other WalletConnect-supported blockchains.
 *
 * Key responsibilities:
 * - Initialize WalletKit SDK
 * - Handle session proposals and requests
 * - Route RPC calls to appropriate chain handlers
 * - Manage session lifecycle
 */

import type { IWalletKit, WalletKitTypes } from '@reown/walletkit';
import { isPaymentLink, WalletKit } from '@reown/walletkit';
import { Core } from '@walletconnect/core';
import type { PaymentInfo, PaymentOption, WalletRpcAction } from '@walletconnect/pay';
import type { AuthTypes, SessionTypes } from '@walletconnect/types';
import {
  buildApprovedNamespaces,
  buildAuthObject,
  getChainsFromRecap,
  getRecapFromResources,
  getSdkError,
  mergeRequiredAndOptionalNamespaces,
  populateAuthPayload,
} from '@walletconnect/utils';

import type {
  confirmDappRequestConnect,
  confirmDappRequestSendTransaction,
  confirmDappRequestSignData,
} from '../../../methods';
import type {
  ApiAnyDisplayError,
  ApiChain,
  ApiDappRequest,
  ApiDappTransfer,
  ApiEmulationResult,
  ApiNetwork,
  EVMChain,
  OnApiUpdate,
} from '../../../types';
import type { StoredDappConnection, StoredSessionChain } from '../../storage';
import type {
  DappDisconnectRequest,
  UnifiedSignDataPayload } from '../../types';
import { ApiCommonError, ApiTransactionError } from '../../../types';
import {
  type DappConnectionRequest,
  type DappConnectionResult,
  type DappEvmRpcProxyRequest,
  type DappEvmRpcProxyResult,
  type DappMethodResult,
  type DappProtocolAdapter,
  type DappProtocolConfig,
  DappProtocolType,
  type DappSignDataRequest,
  type DappTransactionRequest,
} from '../../types';
import {
  CHAIN_IDS,
  type ChainId,
  type EthSignParams,
  type EthSignTypedDataParams,
  EVM_CHAIN_IDS,
  type EvmTransactionParams,
  type PersonalSignParams,
  type WalletCapabilities,
  type WcPayContext,
  type WcPayMerchant,
} from './types';

import {
  APP_ICON_URL,
  APP_NAME,
  APP_WEBSITE_URL,
  IS_AIR_APP,
  IS_EXTENSION,
  WALLET_CONNECT_PAY_APP_ID,
  WALLET_CONNECT_PROJECT_ID,
} from '../../../../config';
import { parseAccountId } from '../../../../util/account';
import {
  WALLETCONNECT_DEEPLINK,
  WALLETCONNECT_UNIVERSAL_URLS,
} from '../../../../util/deeplink/constants';
import { getDappConnectionUniqueId } from '../../../../util/getDappConnectionUniqueId';
import { orderBy } from '../../../../util/iteratees';
import { logDebug, logDebugError } from '../../../../util/logs';
import safeExec from '../../../../util/safeExec';
import { pause } from '../../../../util/schedulers';
import {
  checkIsKycUrlAllowed,
  isWalletConnectPayAccountSwitch,
  isWalletConnectPayUserCancellation,
} from '../../../../util/walletConnectPay';
import { callWindow } from '../../../../util/windowProvider/connector';
import chains from '../../../chains';
import { canBeUserOperationHash, isOwnTypedDataDomain } from '../../../chains/evm/smartAccount/signingDomain';
import { isTypedDataDomainOnChain } from '../../../chains/evm/typedDataChainId';
import { buildTypedDataDomainType, isValidTypedDataDomain } from '../../../chains/evm/typedDataDomain';
import { getEvmProvider } from '../../../chains/evm/util/client';
import {
  fetchMaybeStoredAccount,
  fetchStoredAccounts,
  fetchStoredChainAccount,
  getCurrentAccountIdOrFail,
} from '../../../common/accounts';
import { createDappPromise } from '../../../common/dappPromises';
import { isUpdaterAlive } from '../../../common/helpers';
import { ApiBaseError, ApiUserRejectsError } from '../../../errors';
import { callHook } from '../../../hooks';
import {
  addDapp,
  deleteDapp,
  findLastConnectedAccount,
  getDapp,
  updateDapp,
} from '../../../methods/dapps';
import { getWalletConnectRequestKey, parseWalletConnectDeeplink } from './deeplink';
import { resolveWalletConnectEvmSerializedTx } from './evmTransaction';
import { createWalletConnectFileStorage } from './fileStorage';
import {
  ensureRequestParams,
  formatConnectError,
  getCurrentAccountOrFail,
  getDappByTopic,
  getMissingInjectedRequestedChains,
  getSignedWalletConnectTypedData,
  mergeStoredSessionChains,
  parseWalletConnectTypedData,
  safeHost,
  urlTrustStatusStatusFromWalletConnectVerify,
} from './helpers';
import {
  resolveWalletConnectDappUrl,
  resolveWalletConnectMethodDappUrl,
} from './identity';
import {
  authPayloadChainsToSessionChains,
  buildSessionAuthenticateProtocolData,
  caip2ToHexChainId,
  doesRelayProposalNameNetwork,
  filterCaip2sOnNetwork,
  getAccountChains,
  getEip155Caip2ForEvmChain,
  getRequestedChainsForApproval,
  hexToEip155Caip2,
  isRelayProposalForNewWallet,
  isRelayProposalOnNetwork,
  namespacesToSessionChains,
  normalizeEip155HexChainId,
  WALLET_CONNECT_SUPPORTED_AUTH_METHODS,
} from './namespaces';
import {
  buildPayAccounts,
  buildPayMerchant,
  buildPayPaymentAmount,
  buildPayPaymentInfo,
  mapPayPaymentOption,
  parsePayOptionChain,
  trimPayContextToSigning,
} from './payMapping';
import { READONLY_EVM_RPC_METHODS } from './readonlyMethods';

const EVM_TX_FINALIZATION_POLL_MS = 2000;
const EVM_TX_FINALIZATION_TIMEOUT_MS = 5 * 60 * 1000;
const TYPED_DATA_CHAIN_MISMATCH_MESSAGE = 'Typed data domain chainId does not match the requested chain';
const SMART_ACCOUNT_AUTHORIZATION_MESSAGE = 'A 32-byte message or typed data of the wallet address is not signed';
const MISSING_SIGN_DATA_MESSAGE = 'The message to sign is not a string';
/** How long before its expiry a quote is fetched again, which leaves time for the requests that use it */
const PAY_QUOTE_EXPIRY_MARGIN_MS = 10_000;
const PAY_SIGN_DATA_METHODS: ReadonlySet<string> = /* @__PURE__ */ new Set([
  'personal_sign',
  'eth_sign',
  'eth_signTypedData_v4',
]);

type PendingReturnRequest = {
  key: string;
  shouldReturn: boolean;
  promiseId?: string;
  returnUrl?: string;
  error?: ApiAnyDisplayError;
};

// Derive the EVM chain name set from the same EVM_CHAIN_IDS map the rest of the
// adapter uses; hardcoding here would silently drift when a new chain joins the
// CAIP map (multichain rule §7: chain enumerations live in declared points only).
const EVM_CHAIN_NAMES: ReadonlySet<ApiChain> = /* @__PURE__ */ new Set(
  /* @__PURE__ */ Object.values(EVM_CHAIN_IDS).map((entry) => entry.chain),
);

/**
 * WalletConnect v2 protocol adapter.
 */
class WalletConnectAdapter implements DappProtocolAdapter<DappProtocolType.WalletConnect> {
  readonly protocolType = DappProtocolType.WalletConnect;

  private onUpdate!: OnApiUpdate;

  private initialized = false;

  private walletKit!: IWalletKit;

  private chainDappSupports: NonNullable<DappProtocolConfig['chainDappSupports']> = {};

  // Worker-side coalescer for concurrent reconnects to the same dapp (multiple tabs/iframes of
  // one dapp converging on the worker once their per-page TTL caches expire). Page-side and
  // worker-side dedup are not redundant — they cover different fan-in points.
  private inFlightReconnects = new Map<string, Promise<DappConnectionResult<typeof this.protocolType>>>();

  // Injected extension / in-app browser: coalesce parallel connect() calls for the same dApp URL.
  private inFlightConnects = new Map<string, Promise<DappConnectionResult<typeof this.protocolType>>>();

  private activePayContext?: WcPayContext;

  private pendingReturnRequest?: PendingReturnRequest;

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async init(config: DappProtocolConfig): Promise<void> {
    this.onUpdate = config.onUpdate;
    this.chainDappSupports = config.chainDappSupports ?? {};

    if (this.initialized) {
      return;
    }

    if (!WALLET_CONNECT_PROJECT_ID) {
      logDebugError('WalletConnectAdapter', 'No project ID provided');
      return;
    }

    if (typeof globalThis.indexedDB === 'undefined') {
      throw new Error('WalletConnect is unavailable: indexedDB is not supported');
    }

    if (IS_AIR_APP) {
      (globalThis as typeof globalThis & {
        Linking?: { openURL(url: string): Promise<boolean> };
      }).Linking ??= {
        openURL: (url) => callWindow('openWalletConnectUrl', url),
      };
    }

    //
    // See: https://docs.walletconnect.network/wallet-sdk/web/usage
    //
    const { storage } = config.env;
    const core = new Core({
      projectId: WALLET_CONNECT_PROJECT_ID,
      ...(storage?.type === 'electron' && storage.isWalletConnectIncluded && {
        storage: createWalletConnectFileStorage(),
      }),
    });
    this.walletKit = await WalletKit.init({
      core,
      metadata: {
        name: APP_NAME,
        description: 'Multichain cryptocurrency wallet',
        url: APP_WEBSITE_URL,
        icons: [APP_ICON_URL],
        redirect: IS_AIR_APP ? {
          native: WALLETCONNECT_DEEPLINK,
          universal: WALLETCONNECT_UNIVERSAL_URLS[0],
          linkMode: true,
        } : undefined,
      },
      payConfig: {
        appId: WALLET_CONNECT_PAY_APP_ID,
      },
    });

    this.walletKit.on('session_proposal', this.handleSessionProposal);
    this.walletKit.on('session_request', this.handleSessionRequest);
    this.walletKit.on('session_delete', this.handleSessionDelete);
    this.walletKit.on('session_authenticate', this.handleSessionAuthenticate);

    this.initialized = true;
  }

  async destroy(): Promise<void> {
    if (this.walletKit) {
      this.walletKit.off('session_proposal', this.handleSessionProposal);
      this.walletKit.off('session_request', this.handleSessionRequest);
      this.walletKit.off('session_delete', this.handleSessionDelete);
      this.walletKit.off('session_authenticate', this.handleSessionAuthenticate);
    }

    this.pendingReturnRequest = undefined;
    this.initialized = false;
    return Promise.resolve();
  }

  private bindReturnRequest(key: string, promiseId: string, returnUrl?: string) {
    if (this.pendingReturnRequest && this.pendingReturnRequest.key !== key) return;
    const shouldReturn = this.pendingReturnRequest?.shouldReturn === true;
    this.pendingReturnRequest = { key, shouldReturn, promiseId, returnUrl };
  }

  private bindSessionReturnRequest(topic: string | undefined, requestId: string, promiseId: string) {
    if (!topic) return;
    const requestKey = `session:${topic}:${requestId}`;
    const pendingKey = this.pendingReturnRequest?.key;
    if (pendingKey && pendingKey !== requestKey && pendingKey !== `session:${topic}`) return;

    const shouldReturn = this.pendingReturnRequest?.shouldReturn === true;

    const returnUrl = this.walletKit.getActiveSessions()[topic]?.peer.metadata.redirect?.native;

    this.pendingReturnRequest = { key: requestKey, shouldReturn, promiseId, returnUrl };
  }

  private settleSessionRequest(topic: string, requestId: number) {
    const requestKey = `session:${topic}:${requestId}`;
    this.settleReturnRequest(
      this.pendingReturnRequest?.key === requestKey ? requestKey : `session:${topic}`,
    );
  }

  private markSessionRequestFailed(topic: string, requestId: string | number, error: unknown) {
    const requestKey = `session:${topic}:${requestId}`;
    this.markReturnRequestFailed(
      this.pendingReturnRequest?.key === requestKey ? requestKey : `session:${topic}`,
      error,
    );
  }

  private markReturnRequestFailed(key: string, error: unknown) {
    if (error instanceof ApiUserRejectsError) return;

    const displayError = error instanceof ApiBaseError && error.displayError
      ? error.displayError
      : ApiCommonError.ServerError;

    if (this.pendingReturnRequest?.key === key && this.pendingReturnRequest.promiseId) {
      this.pendingReturnRequest.error = displayError;
    } else {
      this.onUpdate({ type: 'showError', error: displayError });
    }
  }

  private settleReturnRequest(key: string) {
    const request = this.pendingReturnRequest;
    if (request?.key !== key) return;
    this.pendingReturnRequest = undefined;

    if (!request.promiseId) {
      logDebugError('walletConnect:returnToDapp', 'Request finished before its UI was presented', { key });
      return;
    }

    this.onUpdate({
      type: 'dappRequestSettled',
      promiseId: request.promiseId,
      returnStrategy: request.shouldReturn ? request.returnUrl || 'back' : 'none',
      error: request.error,
    });
  }

  // ---------------------------------------------------------------------------
  // WalletConnect Event Handlers (internal)
  // ---------------------------------------------------------------------------

  /**
   * Handle session authenticate (1clickAuth) request from dApp.
   * https://docs.walletconnect.network/wallet-sdk/web/one-click-auth
   */
  private handleSessionAuthenticate = async (payload: WalletKitTypes.SessionAuthenticate) => {
    let dappUniqueId = '';
    let dappAccountId = '';
    let dappUrl = '';
    const pairingTopic = payload.topic;

    try {
      const { id, params, verifyContext, topic } = payload;
      const { requester, authPayload } = params;
      const { network } = parseAccountId(await getCurrentAccountOrFail());
      // `populateAuthPayload` only throws when it is left without a chain, which reaches the user as a server error
      if (!filterCaip2sOnNetwork(authPayload.chains, network).some((caip2) => CHAIN_IDS[caip2])) {
        throw new ApiBaseError('The dApp requests another network', ApiTransactionError.WrongNetwork);
      }

      const populated = populateAuthPayload({
        authPayload,
        // The session is approved for every chain listed here, so EVM chains of another network are not offered
        chains: filterCaip2sOnNetwork(Object.keys(CHAIN_IDS), network),
        methods: WALLET_CONNECT_SUPPORTED_AUTH_METHODS,
      });
      // A payload without a recap comes back with every chain the dApp named
      const populatedAuthPayload = { ...populated, chains: filterCaip2sOnNetwork(populated.chains, network) };
      // The session gets an account for every chain of the recap, whichever of its resources names the chain
      const recap = populated.resources?.length ? getRecapFromResources(populated.resources) : undefined;
      const recapChains = recap ? getChainsFromRecap(recap) : [];
      if (filterCaip2sOnNetwork(recapChains, network).length < recapChains.length) {
        throw new ApiBaseError('The dApp requests another network', ApiTransactionError.WrongNetwork);
      }

      if (!populatedAuthPayload.chains?.length) {
        await this.walletKit.rejectSessionAuthenticate({
          id,
          reason: getSdkError('UNSUPPORTED_CHAINS'),
        });
        return;
      }

      const requestedChains = authPayloadChainsToSessionChains(populatedAuthPayload.chains);

      if (!requestedChains.length) {
        await this.walletKit.rejectSessionAuthenticate({
          id,
          reason: getSdkError('UNSUPPORTED_CHAINS'),
        });
        return;
      }

      const connectionRequest: DappConnectionRequest = {
        protocolType: DappProtocolType.WalletConnect,
        transport: 'relay',
        requestedChains,
        permissions: {
          isAddressRequired: true,
          isPasswordRequired: false,
        },
        protocolData: buildSessionAuthenticateProtocolData(
          payload,
          populatedAuthPayload,
          verifyContext,
        ),
      };

      const request: ApiDappRequest = {
        url: requester.metadata.url,
        identifier: String(id),
      };

      const result = await this.connectRelay(request, connectionRequest, id);

      if (!result.success) {
        return;
      }

      dappUniqueId = getDappConnectionUniqueId(result.session.dapp);
      dappAccountId = result.session.accountId;
      dappUrl = result.session.dapp.url;

      const auths = await this.signSessionAuthenticate(
        topic,
        populatedAuthPayload,
        result.session.accountId,
        dappUrl,
        id,
        result.session.chains,
      );

      const { session } = await this.walletKit.approveSessionAuthenticate({
        id,
        auths,
      });

      if (session) {
        await updateDapp(
          result.session.accountId,
          result.session.dapp.url,
          dappUniqueId,
          { wcTopic: session.topic },
        );
      }
    } catch (err) {
      logDebugError('walletConnect:handleSessionAuthenticate', err);
      this.markReturnRequestFailed(`pairing:${pairingTopic}`, err);

      try {
        await this.walletKit.rejectSessionAuthenticate({
          id: payload.id,
          reason: getSdkError('USER_REJECTED'),
        });
      } catch (rejectErr) {
        logDebugError('walletConnect:handleSessionAuthenticate:reject', rejectErr);
      }

      await deleteDapp(
        dappAccountId,
        dappUrl,
        dappUniqueId,
      );
    } finally {
      this.settleReturnRequest(`pairing:${pairingTopic}`);
    }
  };

  private async signSessionAuthenticate(
    topic: string,
    authPayload: AuthTypes.PayloadParams,
    accountId: string,
    dappUrl: string,
    requestId: number,
    sessionChains: { chain: ApiChain; network: ApiNetwork; address: string }[],
  ): Promise<AuthTypes.Cacao[]> {
    const chainCaip2 = authPayload.chains.find((caip2) => {
      const chainId = CHAIN_IDS[caip2];

      if (!chainId) {
        return false;
      }

      return sessionChains.some(
        (sessionChain) => sessionChain.chain === chainId.chain && sessionChain.network === chainId.network,
      );
    });

    if (!chainCaip2) {
      throw new Error('No supported chain for authentication');
    }

    const chainEntry = CHAIN_IDS[chainCaip2];
    const account = await fetchStoredChainAccount(accountId, chainEntry.chain);
    const address = account.byChain[chainEntry.chain].address;
    const iss = `${chainCaip2}:${address}`;

    const message = this.walletKit.formatAuthMessage({
      request: authPayload,
      iss,
    });

    const signResult = await this.processSignDataRequest(
      { url: dappUrl, accountId },
      {
        id: String(requestId),
        chain: chainEntry.chain,
        payload: {
          url: dappUrl,
          address,
          data: message,
          topic,
          isSessionAuthenticate: true,
          isEthSign: true,
        },
      },
    );

    if (!signResult.success) {
      throw new ApiUserRejectsError();
    }

    return [
      buildAuthObject(
        authPayload,
        { t: 'eip191', s: signResult.result.result },
        iss,
      ),
    ];
  };

  /**
   * Handle incoming session proposal from dApp.
   * This is called when a dApp scans QR code or follows deep link.
   */
  private handleSessionProposal = async (proposal: WalletKitTypes.SessionProposal) => {
    let dappUniqueId = '';
    let dappAccountId = '';
    let dappUrl = '';
    const pairingTopic = proposal.params.pairingTopic;
    try {
      const { id, params } = proposal;
      const { proposer, optionalNamespaces, requiredNamespaces } = params;

      const requiredChains = namespacesToSessionChains(requiredNamespaces);
      const optionalChains = namespacesToSessionChains(optionalNamespaces);

      // Convert to unified connection request
      const connectionRequest: DappConnectionRequest = {
        protocolType: DappProtocolType.WalletConnect,
        transport: 'relay',
        requestedChains: [...requiredChains, ...optionalChains],
        permissions: {
          isAddressRequired: true,
          isPasswordRequired: false,
        },
        protocolData: proposal,
      };

      const request: ApiDappRequest = {
        url: proposer.metadata.url,
        identifier: String(id),
      };

      const result = await this.connectRelay(request, connectionRequest, 1);

      if (!result.success) {
        return;
      }

      dappUniqueId = getDappConnectionUniqueId(result.session.dapp);
      dappAccountId = result.session.accountId;
      dappUrl = result.session.dapp.url;

      const session = await this.walletKit.approveSession({
        id,
        namespaces: result.session.protocolData,
      });

      // now we have session topic, so add it to the dapp
      await updateDapp(
        result.session.accountId,
        result.session.dapp.url,
        dappUniqueId,
        { wcTopic: session.topic },
      );
    } catch (err) {
      logDebugError('walletConnect:handleSessionProposal', err);
      if (pairingTopic) {
        this.markReturnRequestFailed(`pairing:${pairingTopic}`, err);
      }

      await deleteDapp(
        dappAccountId,
        dappUrl,
        dappUniqueId,
      );
    } finally {
      if (pairingTopic) {
        this.settleReturnRequest(`pairing:${pairingTopic}`);
      }
    }
  };

  private async requestTransactionSign(
    id: number,
    { chain, network }: ChainId,
    topic: string,
    url: string,
    tx: string | EvmTransactionParams | string[],
    full?: boolean,
  ) {
    const message: DappTransactionRequest<typeof this.protocolType> = {
      id: String(id),
      chain,
      payload: {
        // Sign and send back to Dapp, not send on wallets behalf
        isSignOnly: true,
        topic,
        network,
        data: tx,
        isFullTxRequested: full,
      },
    };

    const response = await this.processTransactionRequest({ url }, message);

    return response;
  }

  /**
   * Handle incoming session request (RPC call) from dApp.
   */
  private handleSessionRequest = async (event: WalletKitTypes.SessionRequest) => {
    try {
      await this.processSessionRequest(event);
    } catch (err) {
      logDebugError('walletConnect:handleSessionRequest', err);
      this.markSessionRequestFailed(event.topic, event.id, err);
    } finally {
      this.settleSessionRequest(event.topic, event.id);
    }
  };

  private processSessionRequest = async (event: WalletKitTypes.SessionRequest) => {
    const { id, topic, params } = event;
    const { request, chainId } = params;

    const namespace = CHAIN_IDS[chainId];

    const byTopic = await getDappByTopic(topic, 'default');
    if (!byTopic) {
      logDebugError(`walletConnect:handleSessionRequest - Dapp not found for topic: ${topic}`);
      const response = {
        id,
        jsonrpc: '2.0',
        error: getSdkError('INVALID_EVENT'),
      };

      await this.walletKit.respondSessionRequest({ topic: event.topic, response });
      return;
    }

    // Route based on method
    switch (request.method) {
      case 'eth_sendTransaction':
      case 'eth_signTransaction': {
        const paramsList = request.params as EvmTransactionParams[];
        const txParams = paramsList[0];

        if (!txParams) {
          await this.walletKit.respondSessionRequest({
            topic,
            response: {
              id,
              jsonrpc: '2.0',
              error: {
                code: -32602,
                message: 'Invalid params: missing transaction object',
              },
            },
          });
          return;
        }

        if (request.method === 'eth_signTransaction') {
          const response = await this.requestTransactionSign(
            id,
            namespace,
            topic,
            byTopic.dapp.url,
            txParams,
          );

          if (!response.success) {
            return;
          }

          await this.walletKit.respondSessionRequest({
            topic,
            response: {
              id,
              jsonrpc: '2.0',
              result: response.result.result,
            },
          });
        } else {
          const message: DappTransactionRequest<typeof this.protocolType> = {
            id: String(id),
            chain: namespace.chain,
            payload: {
              topic,
              network: namespace.network,
              data: txParams,
            },
          };

          const response = await this.processTransactionRequest({ url: byTopic.dapp.url }, message);

          if (response?.success) {
            await this.walletKit.respondSessionRequest({
              topic,
              response: {
                id,
                jsonrpc: '2.0',
                result: response.result.result,
              },
            });
          }
        }
        break;
      }
      case 'solana_signTransaction': {
        const response = await this.requestTransactionSign(
          id,
          namespace,
          topic,
          byTopic.dapp.url,
          request.params.transaction,
        );

        if (!response.success) {
          return;
        }

        await this.walletKit.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            result: { signature: response.result.result },
          },
        });
        break;
      }
      case 'solana_signAndSendTransaction': {
        const message: DappTransactionRequest<typeof this.protocolType> = {
          id: String(id),
          chain: namespace.chain,
          payload: {
            topic,
            network: namespace.network,
            data: request.params.transaction,
          },
        };

        const response = await this.processTransactionRequest({ url: byTopic.dapp.url }, message);

        if (!response?.success) {
          return;
        }

        await this.walletKit.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            result: { signature: response.result.result },
          },
        });
        break;
      }
      case 'solana_signAllTransactions': {
        const response = await this.requestTransactionSign(
          id,
          namespace,
          topic,
          byTopic.dapp.url,
          request.params.transactions,
          true,
        );

        if (!response.success) {
          return;
        }

        const signedTransactions = response.result.results ?? [response.result.result];

        await this.walletKit.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            result: { transactions: signedTransactions },
          },
        });
        break;
      }

      case 'personal_sign': {
        const [messageHex, from] = request.params as PersonalSignParams;

        const account = await fetchStoredChainAccount(byTopic.accountId, namespace.chain);
        const walletAddress = account.byChain[namespace.chain].address;

        if (chains['ethereum'].normalizeAddress(from) !== walletAddress) {
          await this.walletKit.respondSessionRequest({
            topic,
            response: {
              id,
              jsonrpc: '2.0',
              error: {
                code: 4100,
                message: 'Unauthorized',
              },
            },
          });
          break;
        }

        const message: DappSignDataRequest<typeof this.protocolType> = {
          id: String(id),
          chain: namespace.chain,
          payload: {
            topic,
            data: messageHex,
            isEthSign: true,
          },
        };

        await this.processSignDataRequest({ url: byTopic.dapp.url }, message);
        break;
      }

      case 'eth_sign': {
        const [from, dataHex] = request.params as EthSignParams;

        const account = await fetchStoredChainAccount(byTopic.accountId, namespace.chain);
        const walletAddress = account.byChain[namespace.chain].address;

        if (chains['ethereum'].normalizeAddress(from) !== walletAddress) {
          await this.walletKit.respondSessionRequest({
            topic,
            response: {
              id,
              jsonrpc: '2.0',
              error: {
                code: 4100,
                message: 'Unauthorized',
              },
            },
          });
          break;
        }

        const message: DappSignDataRequest<typeof this.protocolType> = {
          id: String(id),
          chain: namespace.chain,
          payload: {
            topic,
            data: dataHex,
            isEthSign: true,
          },
        };

        await this.processSignDataRequest({ url: byTopic.dapp.url }, message);
        break;
      }

      case 'eth_signTypedData':
      case 'eth_signTypedData_v4': {
        const [from, typedRaw] = request.params as EthSignTypedDataParams;

        const account = await fetchStoredChainAccount(byTopic.accountId, namespace.chain);
        const walletAddress = account.byChain[namespace.chain].address;

        if (chains['ethereum'].normalizeAddress(from) !== walletAddress) {
          await this.walletKit.respondSessionRequest({
            topic,
            response: {
              id,
              jsonrpc: '2.0',
              error: {
                code: 4100,
                message: 'Unauthorized',
              },
            },
          });
          break;
        }

        const eip712 = parseWalletConnectTypedData(typedRaw);

        if (!eip712) {
          await this.walletKit.respondSessionRequest({
            topic,
            response: {
              id,
              jsonrpc: '2.0',
              error: {
                code: -32602,
                message: 'Invalid typed data',
              },
            },
          });
          break;
        }

        const message: DappSignDataRequest<typeof this.protocolType> = {
          id: String(id),
          chain: namespace.chain,
          payload: {
            topic,
            eip712,
            isEthSign: true,
            network: namespace.network,
          },
        };

        await this.processSignDataRequest({ url: byTopic.dapp.url }, message);
        break;
      }

      case 'solana_signMessage': {
        const message: DappSignDataRequest<typeof this.protocolType> = {
          id: String(id),
          chain: namespace.chain,
          payload: {
            topic,
            data: request.params.message,
          },
        };
        await this.processSignDataRequest({ url: byTopic.dapp.url }, message);
        break;
      }

      case 'wallet_getCapabilities': {
        const capabilityParams = request.params as string[];

        await this.getWalletCapabilities(
          id,
          capabilityParams,
          byTopic.accountId,
          topic,
          namespace,
          chainId,
        );
        break;
      }

      default: {
        logDebugError(`walletConnect:handleSessionRequest - unsupported method: ${request.method}`);
        const response = {
          id,
          jsonrpc: '2.0',
          error: getSdkError('WC_METHOD_UNSUPPORTED'),
        };

        await this.walletKit.respondSessionRequest({ topic: event.topic, response });
      }
    }
  };

  /**
   * Handle session deletion (disconnect) from dApp.
   */
  private handleSessionDelete = async (event: { topic: string }) => {
    try {
      const byTopic = (await getDappByTopic(event.topic, 'default'));

      if (!byTopic) {
        return;
      }

      const uniqueId = getDappConnectionUniqueId(byTopic.dapp);

      await deleteDapp(byTopic.accountId, byTopic.dapp.url, uniqueId);

      this.onUpdate({ type: 'updateDapps' });
    } catch (err) {
      logDebugError('walletConnect:handleSessionDelete', err);
    }
  };

  // ---------------------------------------------------------------------------
  // DappProtocolAdapter: Connection Handling
  // ---------------------------------------------------------------------------

  /**
   * Entry point for injected and bridged dApps, whose identity is the transport origin in `request.url`.
   * Relay connections start only from WalletKit events, through `connectRelay`.
   */
  async connect(
    request: ApiDappRequest,
    message: DappConnectionRequest<typeof this.protocolType>,
    requestId: number,
  ): Promise<DappConnectionResult<typeof this.protocolType>> {
    if (message.transport !== 'extension' && message.transport !== 'inAppBrowser') {
      logDebugError('walletConnect:connect', 'Unsupported transport');

      return {
        success: false,
        error: {
          code: 0,
          message: 'Unsupported transport',
        },
      };
    }

    const dappUrl = resolveWalletConnectDappUrl({
      requestUrl: request.url,
      metadataUrl: message.protocolData.params.proposer.metadata.url,
      transport: message.transport,
    });

    logDebug('walletConnect:connect:enter', {
      host: safeHost(dappUrl),
      transport: message.transport,
    });

    return this.connectInjectedTransport(request, message, requestId, dappUrl);
  }

  /**
   * Connects a session proposal or session authenticate request received over the WalletConnect relay.
   * The dApp URL comes from the proposer metadata and the trust status from the Verify API context.
   */
  private connectRelay(
    request: ApiDappRequest,
    message: DappConnectionRequest<typeof this.protocolType>,
    requestId: number,
  ): Promise<DappConnectionResult<typeof this.protocolType>> {
    const dappUrl = resolveWalletConnectDappUrl({
      requestUrl: request.url,
      metadataUrl: message.protocolData.params.proposer.metadata.url,
      transport: 'relay',
    });

    logDebug('walletConnect:connect:enter', {
      host: safeHost(dappUrl),
      transport: 'relay',
    });

    return this.connectWithApprovalModal(request, message, requestId, dappUrl, true);
  }

  private buildInjectedConnectKey(dappUrl: string, uniqueId: string): string {
    return `${dappUrl}\0${uniqueId}`;
  }

  private async findInjectedDappAtUrl(
    dappUrl: string,
    request: ApiDappRequest,
  ): Promise<{ accountId: string; uniqueId: string; dapp: StoredDappConnection } | undefined> {
    const uniqueId = getDappConnectionUniqueId({ ...request, url: dappUrl });

    if (request.accountId) {
      const dapp = await getDapp(request.accountId, dappUrl, uniqueId);
      return dapp?.chains?.length ? { accountId: request.accountId, uniqueId, dapp } : undefined;
    }

    try {
      const accountId = await getCurrentAccountOrFail();
      const dapp = await getDapp(accountId, dappUrl, uniqueId);

      if (dapp?.chains?.length) {
        return { accountId, uniqueId, dapp };
      }
    } catch {
      // Fall through to the last connected account for this URL.
    }

    try {
      const accountId = await getCurrentAccountIdOrFail();
      const { network } = parseAccountId(accountId);
      const lastAccountId = await findLastConnectedAccount(network, dappUrl);

      if (!lastAccountId) {
        return undefined;
      }

      const dapp = await getDapp(lastAccountId, dappUrl, uniqueId);

      if (dapp?.chains?.length) {
        return { accountId: lastAccountId, uniqueId, dapp };
      }
    } catch {
      return undefined;
    }

    return undefined;
  }

  private async tryInjectedSilentConnect(
    request: ApiDappRequest,
    message: DappConnectionRequest<typeof this.protocolType>,
    requestId: number,
    dappUrl: string,
  ): Promise<DappConnectionResult<typeof this.protocolType> | undefined> {
    const located = await this.findInjectedDappAtUrl(dappUrl, request);

    if (!located) {
      return undefined;
    }

    const { accountId, uniqueId, dapp: existingDapp } = located;
    const missingRequests = getMissingInjectedRequestedChains(
      existingDapp.chains ?? [],
      message.requestedChains,
    );

    let chains = existingDapp.chains ?? [];
    let dapp = existingDapp;

    if (missingRequests.length > 0) {
      const { network } = parseAccountId(accountId);

      try {
        const newChains = await getAccountChains(message, network, accountId, missingRequests);
        chains = mergeStoredSessionChains(chains, newChains);

        dapp = {
          ...existingDapp,
          chains,
          connectedAt: Date.now(),
        };

        await addDapp(accountId, dapp, uniqueId);

        this.onUpdate({ type: 'updateDapps' });
      } catch (err) {
        logDebugError('walletConnect:connect:silentMerge', err);

        return undefined;
      }
    } else {
      await updateDapp(accountId, dappUrl, uniqueId, { connectedAt: Date.now() });
    }

    logDebug('walletConnect:connect:silent', {
      host: safeHost(dappUrl),
      chains: chains.length,
      merged: missingRequests.length > 0,
    });

    return {
      success: true,
      session: {
        id: String(requestId),
        protocolType: this.protocolType,
        accountId,
        dapp,
        chains,
        connectedAt: Date.now(),
        protocolData: undefined as unknown as SessionTypes.Namespaces,
      },
    };
  }

  private async connectInjectedTransport(
    request: ApiDappRequest,
    message: DappConnectionRequest<typeof this.protocolType>,
    requestId: number,
    dappUrl: string,
  ): Promise<DappConnectionResult<typeof this.protocolType>> {
    const uniqueId = getDappConnectionUniqueId({ ...request, url: dappUrl });
    const connectKey = this.buildInjectedConnectKey(dappUrl, uniqueId);
    const inFlight = this.inFlightConnects.get(connectKey);

    if (inFlight) {
      logDebug('walletConnect:connect:awaitInFlight', { host: safeHost(dappUrl) });

      await inFlight.catch(() => {});

      const silent = await this.tryInjectedSilentConnect(request, message, requestId, dappUrl);

      if (silent) {
        return silent;
      }
    } else {
      const silent = await this.tryInjectedSilentConnect(request, message, requestId, dappUrl);

      if (silent) {
        return silent;
      }
    }

    const promise = this.connectWithApprovalModal(request, message, requestId, dappUrl, false);
    this.inFlightConnects.set(connectKey, promise);

    try {
      return await promise;
    } finally {
      this.inFlightConnects.delete(connectKey);
    }
  }

  private async connectWithApprovalModal(
    request: ApiDappRequest,
    message: DappConnectionRequest<typeof this.protocolType>,
    requestId: number,
    dappUrl: string,
    isRelay: boolean,
  ): Promise<DappConnectionResult<typeof this.protocolType>> {
    // Only relay proposals carry a pairing topic and a return URL; other transports get them from the page.
    const pairingTopic = isRelay ? message.protocolData.params.pairingTopic : undefined;
    const returnUrl = isRelay ? message.protocolData.params.proposer.metadata.redirect?.native : undefined;

    try {
      // Note: For WalletConnect, connections are initiated via handleSessionProposal
      // This method would be called if we want to programmatically initiate a connection

      await this.openExtensionPopup(true);

      this.onUpdate({
        type: 'dappLoading',
        connectionType: 'connect',
      });

      let accountId = request.accountId ?? await getCurrentAccountOrFail();
      let { network } = parseAccountId(accountId);

      let chains: StoredSessionChain[] = [];

      const urlTrustStatus = request.urlTrustStatus
        ?? (isRelay
          ? urlTrustStatusStatusFromWalletConnectVerify(message.protocolData.verifyContext)
          : 'verified');

      // A proposal with no chain on the current network gets the network error, not a wallet of the other network
      if (isRelay && !doesRelayProposalNameNetwork(message, network)) {
        throw new ApiBaseError('The dApp requests another network', ApiTransactionError.WrongNetwork);
      }

      let multichainResolution: 'switched-account' | 'needs-new-wallet' | undefined = undefined;

      const accountChains = await this.getConnectableChains(message, accountId);

      if (accountChains) {
        chains = accountChains;
      } else {
        const multichainAccount = await this.findMultichainAccount(message, network);

        if (multichainAccount) {
          ({ accountId, chains } = multichainAccount);
          network = parseAccountId(accountId).network;
          multichainResolution = 'switched-account';
        } else {
          // A new multichain wallet is created on the current network, so it is offered only when it could connect
          if (isRelay && !isRelayProposalForNewWallet(message, network)) {
            throw new ApiBaseError('The dApp requests another network', ApiTransactionError.WrongNetwork);
          }

          multichainResolution = 'needs-new-wallet';
        }
      }

      let dapp: StoredDappConnection = {
        name: message.protocolData.params.proposer.metadata.name,
        iconUrl: message.protocolData.params.proposer.metadata.icons[0],
        protocolType: this.protocolType,
        chains,
        url: dappUrl,
        connectedAt: Date.now(),
        wcPairingTopic: pairingTopic,
        urlTrustStatus,
      };

      const uniqueId = getDappConnectionUniqueId(dapp);
      const { promiseId, promise } = createDappPromise();

      if (pairingTopic) {
        this.bindReturnRequest(`pairing:${pairingTopic}`, promiseId, returnUrl);
      }
      this.onUpdate({
        type: 'dappConnect',
        identifier: String(requestId),
        promiseId,
        accountId,
        dapp: { ...dapp, chains: getRequestedChainsForApproval(message, network, chains) },
        permissions: {
          address: !!message.permissions?.isAddressRequired,
          proof: !!message.permissions?.isPasswordRequired,
        },
        multichainResolution,
      });

      const confirmation: Parameters<typeof confirmDappRequestConnect>[1] = await promise;

      // Recalculate chains in case of account change from modal or a new wallet
      if (confirmation.accountId !== accountId) {
        accountId = confirmation.accountId;
        request.accountId = accountId;
      }

      network = parseAccountId(accountId).network;
      chains = await getAccountChains(message, network, accountId, message.requestedChains);

      if (isRelay && !isRelayProposalOnNetwork(message, chains, network)) {
        throw new ApiBaseError('The dApp requests another network', ApiTransactionError.WrongNetwork);
      }

      // A chain of the dApp that the account lacks, or that the wallet doesn't know, stays out of the session. A relay
      // session keeps the network the dApp names, so each chain takes the session chain of its own network.
      function getSessionAccounts(caip2s: string[] = []) {
        return (isRelay ? filterCaip2sOnNetwork(caip2s, network) : caip2s).flatMap((caip2) => {
          const sessionChain = chains.find((accountChain) => (
            CHAIN_IDS[caip2]?.chain === accountChain.chain
            && (!isRelay || CHAIN_IDS[caip2].network === accountChain.network)
          ));
          return sessionChain ? [{ caip2, address: sessionChain.address }] : [];
        });
      }
      // A namespace named among both the required and the optional ones gets the chains of both
      const namespaces = Object.entries(mergeRequiredAndOptionalNamespaces(
        message.protocolData.params.requiredNamespaces,
        message.protocolData.params.optionalNamespaces,
      )).flatMap(([name, namespace]) => {
        const accounts = getSessionAccounts(namespace.chains);
        if (!accounts.length) return [];

        return [[name, {
          ...namespace,
          chains: accounts.map(({ caip2 }) => caip2),
          accounts: accounts.map(({ caip2, address }) => `${caip2}:${address}`),
        }] as const];
      });

      const approvedNamespaces = buildApprovedNamespaces({
        proposal: message.protocolData.params,
        supportedNamespaces: Object.fromEntries(namespaces),
      });

      dapp = {
        ...dapp,
        chains,
      };

      await addDapp(accountId, dapp, uniqueId);

      this.onUpdate({ type: 'updateDapps' });
      this.onUpdate({ type: 'dappConnectComplete' });

      logDebug('walletConnect:connect:done', { host: safeHost(dapp.url), chains: chains.length });

      return {
        success: true,
        session: {
          id: String(requestId),
          protocolType: this.protocolType,
          accountId,
          dapp,
          chains,
          connectedAt: new Date().getTime(),
          protocolData: approvedNamespaces,
        },
      };
    } catch (err) {
      logDebugError('walletConnect:connect', err);
      if (pairingTopic) {
        this.markReturnRequestFailed(`pairing:${pairingTopic}`, err);
      }

      if (isRelay) {
        try {
          if (message.protocolData.isSessionAuthenticate) {
            await this.walletKit.rejectSessionAuthenticate({
              id: message.protocolData.id,
              reason: getSdkError('USER_REJECTED'),
            });
          } else {
            await this.walletKit.rejectSession({
              id: message.protocolData.id,
              reason: getSdkError('USER_REJECTED'),
            });
          }
        } catch (rejectErr) {
          logDebugError('walletConnect:connect:reject', rejectErr);
        }
      }

      safeExec(() => {
        this.onUpdate({
          type: 'dappCloseLoading',
          connectionType: 'connect',
        });
      });

      return formatConnectError(requestId, err);
    }
  }

  /** The first multichain wallet that can connect, with its session chains */
  private async findMultichainAccount(message: DappConnectionRequest<typeof this.protocolType>, network: ApiNetwork) {
    const accountIds = Object.entries(await fetchStoredAccounts())
      .filter(([, account]) => account.type === 'bip39')
      .map(([accountId]) => accountId);
    // Classic lists only the wallets of the current network, so they come first
    const sortedAccountIds = orderBy(accountIds, (accountId) => (
      parseAccountId(accountId).network === network ? 0 : 1
    ));

    for (const accountId of sortedAccountIds) {
      const chains = await this.getConnectableChains(message, accountId);
      if (chains) {
        return { accountId, chains };
      }
    }

    return undefined;
  }

  /** The session chains of the account, when it can connect */
  private async getConnectableChains(message: DappConnectionRequest<typeof this.protocolType>, accountId: string) {
    const { network } = parseAccountId(accountId);

    try {
      const chains = await getAccountChains(message, network, accountId, message.requestedChains);
      return message.transport !== 'relay' || isRelayProposalOnNetwork(message, chains, network) ? chains : undefined;
    } catch {
      // The account lacks a chain the dApp requires or every chain it names
      return undefined;
    }
  }

  async reconnect(
    request: ApiDappRequest,
    requestId: number,
  ): Promise<DappConnectionResult<typeof this.protocolType>> {
    let key: string | undefined;
    try {
      // WalletConnect sessions are automatically restored by the SDK, but injected are not

      const { url, accountId } = await ensureRequestParams(request);
      const uniqueId = getDappConnectionUniqueId(request);
      key = `${accountId} ${url} ${uniqueId}`;

      const inFlight = this.inFlightReconnects.get(key);
      if (inFlight) {
        logDebug('walletConnect:reconnect:coalesced', { host: safeHost(url) });
        return await inFlight;
      }

      const promise = this.reconnectInner(url, accountId, uniqueId, requestId);
      this.inFlightReconnects.set(key, promise);
      try {
        return await promise;
      } finally {
        this.inFlightReconnects.delete(key);
      }
    } catch (err) {
      if (key) this.inFlightReconnects.delete(key);
      logDebugError('walletConnect:reconnect', err);
      return formatConnectError(requestId, err);
    }
  }

  private async reconnectInner(
    url: string,
    accountId: string,
    uniqueId: string,
    requestId: number,
  ): Promise<DappConnectionResult<typeof this.protocolType>> {
    logDebug('walletConnect:reconnect:enter', { host: safeHost(url) });

    const currentDapp = await getDapp(accountId, url, uniqueId);

    if (!currentDapp) {
      logDebug('walletConnect:reconnect:nodapp', { host: safeHost(url) });
      return {
        success: false,
        error: {
          code: 0,
          message: 'No dApp found',
        },
      };
    }

    await updateDapp(accountId, url, uniqueId, { connectedAt: Date.now() });

    logDebug('walletConnect:reconnect:done', { host: safeHost(url), chains: currentDapp.chains?.length ?? 0 });

    return {
      success: true,
      session: {
        id: String(requestId),
        protocolType: this.protocolType,
        accountId,
        dapp: currentDapp,
        chains: currentDapp.chains!,
        connectedAt: new Date().getTime(),
        // reconnect is used only in injected env, so we need only `chains` field in return object
        protocolData: undefined as unknown as SessionTypes.Namespaces,
      },
    };
  }

  async disconnect(
    request: ApiDappRequest,
    message: DappDisconnectRequest,
  ): Promise<DappMethodResult<typeof this.protocolType>> {
    let dapp: StoredDappConnection | undefined = undefined;

    const uniqueId = getDappConnectionUniqueId(request);

    logDebug('walletConnect:disconnect:enter', {
      host: safeHost(request.url),
      requestId: message.requestId,
      // Heuristic, not a contract: solanaConnectBridgeApi resets its counter to 0 before
      // sending disconnect, while the EVM bridge increments from a counter that starts at 0
      // (so its first disconnect is '1'). Breaks if either bridge's id scheme changes.
      source: message.requestId === '0' ? 'solana-standard' : 'evm-or-other',
    });

    try {
      const { url, accountId } = await ensureRequestParams(request);

      dapp = (await getDapp(accountId, url, uniqueId))!;

      if (!dapp) {
        throw new Error('No dApp found');
      }

      await deleteDapp(accountId, dapp.url, uniqueId);

      this.onUpdate({ type: 'updateDapps' });
    } catch (err) {
      logDebugError('walletConnect:disconnect', err);
    }

    logDebug('walletConnect:disconnect:done', {
      host: safeHost(request.url),
      requestId: message.requestId,
      hadDapp: !!dapp,
    });

    return {
      success: true,
      result: {
        id: message.requestId,
        result: '',
      },
    };
  }

  async closeRemoteConnection(accountId: string, dapp: StoredDappConnection): Promise<void> {
    // extension dapp - only act in pageScript & storage, so we dont need to call WC
    if (!dapp.wcTopic) {
      return;
    }

    try {
      await this.walletKit.disconnectSession({
        topic: dapp.wcTopic,
        reason: getSdkError('USER_DISCONNECTED'),
      });
    } catch (err) {
      logDebugError('walletConnect:closeRemoteConnection', err);
    }
  }

  // ---------------------------------------------------------------------------
  // DappProtocolAdapter: Request Handling
  // ---------------------------------------------------------------------------

  /**
   * Entry point for injected and bridged dApps, whose identity is the transport origin in `request.url`.
   * Requests on relay sessions carry a topic and come only from WalletKit events, through
   * `processTransactionRequest`.
   */
  async sendTransaction(
    request: ApiDappRequest,
    message: DappTransactionRequest<typeof this.protocolType>,
  ): Promise<DappMethodResult<typeof this.protocolType>> {
    if (message.payload.topic || message.payload.isSessionAuthenticate) {
      logDebugError('walletConnect:sendTransaction', 'Relay session requests are accepted only from WalletKit events');

      return {
        success: false,
        error: { code: 0, message: 'Unsupported request' },
      };
    }

    return this.processTransactionRequest(request, message);
  }

  private async processTransactionRequest(
    request: ApiDappRequest,
    message: DappTransactionRequest<typeof this.protocolType>,
  ): Promise<DappMethodResult<typeof this.protocolType>> {
    try {
      let dapp: StoredDappConnection | undefined = undefined;
      let accountId: string | undefined = undefined;
      let accountAddress: string | undefined = undefined;

      if (message.payload.topic) {
        const byTopic = (await getDappByTopic(message.payload.topic, 'default'));

        if (!byTopic) {
          throw new Error(`No dApp found for topic ${message.payload.topic}`);
        }

        dapp = byTopic.dapp;
        accountId = byTopic.accountId;
        accountAddress = (await fetchStoredChainAccount(accountId, message.chain)).byChain[message.chain].address;
      } else {
        const uniqueId = getDappConnectionUniqueId(request);
        const dappUrl = resolveWalletConnectMethodDappUrl(request.url);

        accountId = await this.resolveInjectedAccountId(
          request,
          message.chain,
          message.payload.address!,
          dappUrl,
          uniqueId,
        );

        dapp = accountId ? await getDapp(accountId, dappUrl, uniqueId) : undefined;

        if (!accountId || !dapp) {
          return {
            success: false,
            error: { code: 0, message: 'Please reconnect your wallet from the dapp.' },
          };
        }

        accountAddress = await this.resolveInjectedSignerAddress(accountId, message.chain, message.payload.address!);
      }

      logDebug('walletConnect:sendTransaction:enter', {
        host: safeHost(dapp?.url),
        chain: message.chain,
        isSignOnly: !!message.payload.isSignOnly,
        hasTopic: !!message.payload.topic,
      });

      const { network } = parseAccountId(accountId);

      const isBatchSign = Array.isArray(message.payload.data);

      const txBatch = isBatchSign ? message.payload.data as string[] : undefined;

      if (txBatch && message.payload.isSignOnly !== true) {
        throw new Error('Invalid params: batch sending is not supported');
      }

      let serializedTxForPreview: string;

      if (message.chain !== 'solana') {
        // A relay request names its network, while the transaction is built, signed and sent on the account's
        if (message.payload.topic && message.payload.network !== network) {
          throw new Error('Invalid params: the request is not on the network of the account');
        }

        // Only Solana signs a batch; an EVM array would skip the checks of `resolveWalletConnectEvmSerializedTx`
        if (txBatch) {
          throw new Error('Invalid params: batch signing is not supported on this chain');
        }

        const caip2 = getEip155Caip2ForEvmChain(message.chain as EVMChain, network);

        if (!caip2) {
          throw new Error('Unknown EVM chain/network');
        }

        const raw = message.payload.data;

        if (raw === undefined) {
          throw new Error('Invalid params: missing transaction data');
        }

        serializedTxForPreview = await resolveWalletConnectEvmSerializedTx({
          raw: raw as string | EvmTransactionParams,
          chain: message.chain as EVMChain,
          network,
          caip2,
          signerAddress: accountAddress,
        });
      } else if (txBatch) {
        serializedTxForPreview = txBatch[0];
      } else {
        const raw = message.payload.data;

        if (typeof raw !== 'string') {
          throw new Error('Invalid transaction data');
        }

        serializedTxForPreview = raw;
      }

      await this.openExtensionPopup(true);

      this.onUpdate({
        type: 'dappLoading',
        connectionType: 'sendTransaction',
        accountId,
      });

      let transfers: ApiDappTransfer[];
      let emulation: ApiEmulationResult | undefined;

      if (txBatch) {
        transfers = [];
        const emulations: ApiEmulationResult[] = [];

        for (const rawTx of txBatch) {
          const parsed = await this.chainDappSupports[message.chain]!.parseTransactionForPreview!(
            rawTx,
            accountAddress,
            network,
          );

          const [transfer] = parsed.transfers;

          if (!transfer) {
            throw new Error('No transfers found in batch transaction preview');
          }

          const dangerous = parsed.transfers.find((parsedTransfer) => parsedTransfer.isDangerous);
          transfers.push({
            ...transfer,
            isUnknown: !parsed.emulation || parsed.transfers.some((parsedTransfer) => parsedTransfer.isUnknown),
            isDangerous: Boolean(dangerous),
            ...(dangerous?.dangerTitle && { dangerTitle: dangerous.dangerTitle }),
          });

          if (parsed.emulation) {
            emulations.push(parsed.emulation);
          }
        }

        if (emulations.length === txBatch.length) {
          emulation = emulations[0];

          if (emulations.length > 1) {
            emulation = {
              activities: emulations.flatMap((result, txIndex) => result.activities.map((activity) => ({
                ...activity,
                id: `${txIndex}-${activity.id}`,
              }))),
              networkFee: emulations.reduce((sum, result) => sum + result.networkFee, 0n),
              realFee: emulations.reduce((sum, result) => sum + result.realFee, 0n),
              received: emulations.reduce((sum, result) => sum + result.received, 0n),
              traceOutputs: emulations.flatMap((result) => result.traceOutputs),
            };
          }
        }
      } else {
        const parsed = await this.chainDappSupports[message.chain]!.parseTransactionForPreview!(
          serializedTxForPreview,
          accountAddress,
          network,
        );

        transfers = parsed.transfers;
        emulation = parsed.emulation;
      }

      const { promiseId, promise } = createDappPromise();

      this.bindSessionReturnRequest(message.payload.topic, message.id, promiseId);
      this.onUpdate({
        type: 'dappSendTransactions',
        promiseId,
        accountId,
        dapp,
        operationChain: message.chain,
        transactions: transfers,
        emulation,
        validUntil: Math.floor(Date.now() / 1000 + 60 * 5),
        vestingAddress: undefined,
        shouldHideTransfers: true,
        isLegacyOutput: !message.payload.isFullTxRequested,
      });

      const signedTransactions: Parameters<
            typeof confirmDappRequestSendTransaction<typeof this.protocolType>
      >[1] = await promise;

      if (!Array.isArray(signedTransactions)) {
        throw new Error('MFA confirmation is not supported for WalletConnect transactions');
      }

      if (!message.payload.isSignOnly) {
        const sentTransaction = await this.chainDappSupports[message.chain]!.sendSignedTransaction!(
          signedTransactions[0].payload.signedTx,
          network,
        );

        this.onUpdate({
          type: 'dappTransferComplete',
          promiseId,
          accountId,
          externalMsgHashNorm: sentTransaction,
        });

        logDebug('walletConnect:sendTransaction:done', { host: safeHost(dapp?.url), chain: message.chain, sent: true });

        return {
          success: true,
          result: {
            result: sentTransaction,
            id: message.id,
          },
        };
      }

      if (txBatch && signedTransactions.length !== txBatch.length) {
        throw new Error('Signed transaction count does not match the requested batch');
      }

      this.onUpdate({
        type: 'dappTransferComplete',
        promiseId,
        accountId,
      });

      // DApp accepts signedTx in extension and signature only in walletConnect
      const useSignatureOnly = message.payload.topic && !message.payload.isFullTxRequested;

      const toReturn = useSignatureOnly
        ? signedTransactions[0].payload.signature
        : signedTransactions[0].payload.signedTx;

      logDebug('walletConnect:sendTransaction:done', { host: safeHost(dapp?.url), chain: message.chain, sent: false });

      return {
        success: true,
        result: {
          result: toReturn,
          ...(isBatchSign && {
            results: signedTransactions.map((signedTransaction) => (
              useSignatureOnly
                ? signedTransaction.payload.signature
                : signedTransaction.payload.signedTx
            )),
          }),
          id: message.id,
        },
      };
    } catch (err) {
      logDebugError('walletConnect:sendTransaction', err);

      if (message.payload.topic) {
        this.markSessionRequestFailed(message.payload.topic, message.id, err);
        const response = {
          id: Number(message.id),
          jsonrpc: '2.0',
          error: getSdkError('USER_REJECTED'),
        };

        try {
          await this.walletKit.respondSessionRequest({ topic: message.payload.topic, response });
        } catch (respondErr) {
          logDebugError('walletConnect:sendTransaction:respondSessionRequest', respondErr);
        }
      }

      return formatConnectError(Number(message.id), err);
    }
  }

  /**
   * Entry point for injected and bridged dApps, whose identity is the transport origin in `request.url`.
   * Requests on relay sessions and session authenticate signatures carry a topic and come only from
   * WalletKit events, through `processSignDataRequest`.
   */
  async signData(
    request: ApiDappRequest,
    message: DappSignDataRequest<typeof this.protocolType>,
  ): Promise<DappMethodResult<typeof this.protocolType>> {
    if (message.payload.topic || message.payload.isSessionAuthenticate) {
      logDebugError('walletConnect:signData', 'Relay session requests are accepted only from WalletKit events');

      return {
        success: false,
        error: { code: 0, message: 'Unsupported request' },
      };
    }

    return this.processSignDataRequest(request, message);
  }

  private async processSignDataRequest(
    request: ApiDappRequest,
    message: DappSignDataRequest<typeof this.protocolType>,
  ): Promise<DappMethodResult<typeof this.protocolType>> {
    try {
      let dapp: StoredDappConnection | undefined = undefined;
      let accountId: string | undefined = undefined;

      if (message.payload.topic) {
        const byTopic = (await getDappByTopic(
          message.payload.topic,
          message.payload.isSessionAuthenticate ? 'pairing' : 'default',
        ));

        if (!byTopic) {
          throw new Error(`No dApp found for topic ${message.payload.topic}`);
        }

        dapp = byTopic.dapp;
        accountId = byTopic.accountId;
      } else {
        const uniqueId = getDappConnectionUniqueId(request);
        const dappUrl = resolveWalletConnectMethodDappUrl(request.url);

        accountId = await this.resolveInjectedAccountId(
          request,
          message.chain,
          message.payload.address!,
          dappUrl,
          uniqueId,
        );

        dapp = accountId ? await getDapp(accountId, dappUrl, uniqueId) : undefined;

        if (!accountId || !dapp) {
          return {
            success: false,
            error: { code: 0, message: 'Please reconnect your wallet from the dapp.' },
          };
        }

        await this.resolveInjectedSignerAddress(accountId, message.chain, message.payload.address!);
      }

      if (!dapp || !accountId) {
        throw new Error('walletConnect:signData: no dapp/accountId resolved');
      }

      const { network } = parseAccountId(accountId);
      // Only relay requests, which the adapter builds from the session request, carry a network
      const typedDataNetwork = (message.payload.topic && message.payload.network) || network;
      const typedData = message.payload.eip712 && parseWalletConnectTypedData(message.payload.eip712);

      if (message.payload.eip712 && (!typedData || !isValidTypedDataDomain(typedData.domain))) {
        return await this.rejectTypedData(message, 'Invalid typed data');
      }

      if (
        typedData
        && (
          (network === 'testnet' && typedDataNetwork === 'mainnet')
          || !isTypedDataDomainOnChain(typedData.domain, typedDataNetwork, message.chain as EVMChain)
        )
      ) {
        return await this.rejectTypedData(message, TYPED_DATA_CHAIN_MISMATCH_MESSAGE);
      }

      if (!typedData) {
        const { data } = message.payload;
        const refusal = typeof data === 'string'
          ? this.chainDappSupports[message.chain]?.getSignDataRefusal?.({ type: 'binary', bytes: data })
          : MISSING_SIGN_DATA_MESSAGE;

        if (refusal) {
          return await this.rejectTypedData(message, refusal);
        }
      }

      if (await this.isSmartAccountAuthorizationRequest(accountId, message, typedData?.domain)) {
        return await this.rejectTypedData(message, SMART_ACCOUNT_AUTHORIZATION_MESSAGE);
      }

      // The message takes far longer to check than the domain, so it comes last
      const eip712 = typedData && getSignedWalletConnectTypedData(typedData);

      if (typedData && !eip712) {
        return await this.rejectTypedData(message, 'Invalid typed data');
      }

      await this.openExtensionPopup(true);

      logDebug('walletConnect:signData:enter', {
        host: safeHost(dapp.url),
        chain: message.chain,
        isEthSign: message.payload.isEthSign,
        hasEip712: !!message.payload.eip712,
        hasTopic: !!message.payload.topic,
      });

      this.onUpdate({
        type: 'dappLoading',
        connectionType: 'signData',
        accountId,
        isSse: false,
      });

      const { promiseId, promise } = createDappPromise();

      let simplePaloadToSign: UnifiedSignDataPayload;

      if (!eip712) {
        simplePaloadToSign = {
          type: 'binary',
          bytes: message.payload.data as string,
        };
      }

      const payloadToSign: UnifiedSignDataPayload = eip712
        ? {
          type: 'eip712',
          domain: eip712.domain,
          types: { ...eip712.types, EIP712Domain: buildTypedDataDomainType(eip712.domain) },
          primaryType: eip712.primaryType,
          message: eip712.message,
          network: typedDataNetwork,
        }
        : simplePaloadToSign!;

      logDebug('walletConnect:signData:request', {
        host: safeHost(dapp.url),
        chain: message.chain,
        isEthSign: !!message.payload.isEthSign,
        eip712Domain: message.payload.eip712?.domain?.name,
        eip712PrimaryType: message.payload.eip712?.primaryType,
        msgId: message.id,
        hasTopic: !!message.payload.topic,
      });

      if (!message.payload.isSessionAuthenticate) {
        this.bindSessionReturnRequest(message.payload.topic, message.id, promiseId);
      }
      this.onUpdate({
        type: 'dappSignData',
        operationChain: message.chain,
        promiseId,
        accountId,
        dapp,
        payloadToSign,
      });

      const result: Parameters<typeof confirmDappRequestSignData<typeof this.protocolType>>[1] = await promise;

      logDebug('walletConnect:signData:signed', {
        host: safeHost(dapp.url),
        chain: message.chain,
        msgId: message.id,
        signatureLength: result?.result?.signature?.length,
      });

      this.onUpdate({
        type: 'dappSignDataComplete',
        promiseId,
        accountId,
      });

      if (message.payload.topic && !message.payload.isSessionAuthenticate) {
        // EVM personal_sign/eth_sign/eth_signTypedData* expect a plain signature hex string.
        // Solana signMessage expects { signature }.
        const signatureResult = message.payload.isEthSign
          ? result.result.signature
          : { signature: result.result.signature };

        const response = {
          id: Number(message.id),
          jsonrpc: '2.0',
          result: signatureResult,
        };

        await this.walletKit.respondSessionRequest({ topic: message.payload.topic, response });
      }

      logDebug('walletConnect:signData:done', { host: safeHost(dapp.url), chain: message.chain });

      return {
        success: true,
        result: {
          result: result.result.signature,
          id: message.id,
        },
      };
    } catch (err) {
      logDebugError('walletConnect:signData', err);

      if (message.payload.topic) {
        if (!message.payload.isSessionAuthenticate) {
          this.markSessionRequestFailed(message.payload.topic, message.id, err);
        }
        const response = {
          id: Number(message.id),
          jsonrpc: '2.0',
          error: getSdkError('USER_REJECTED'),
        };

        try {
          await this.walletKit.respondSessionRequest({ topic: message.payload.topic, response });
        } catch (respondErr) {
          logDebugError('walletConnect:signData:respondSessionRequest', respondErr);
        }
      }
      return formatConnectError(Number(message.id), err);
    }
  }

  /**
   * The stored address of the account that signs an injected request. The page names an address of its own, which
   * must be this one, so a preview never describes a wallet other than the one that signs.
   */
  private async resolveInjectedSignerAddress(accountId: string, chain: ApiChain, address: string): Promise<string> {
    const signerAddress = (await fetchStoredChainAccount(accountId, chain)).byChain[chain].address;

    if (chains[chain].normalizeAddress(signerAddress) !== chains[chain].normalizeAddress(address)) {
      throw new Error('The requested address does not belong to the wallet that signs');
    }

    return signerAddress;
  }

  /**
   * The account behind an injected request. For the in-app browser it is the request's account (the wallet active in
   * the browser session). Otherwise it is the latest account holding `address` with a connection to this dApp, since
   * one key can back several wallets, also on different networks; none when no account holding `address` is
   * connected, so the answer to such a page does not tell whether `address` is the user's.
   */
  private async resolveInjectedAccountId(
    request: ApiDappRequest,
    chain: ApiChain,
    address: string,
    dappUrl: string,
    uniqueId: string,
  ): Promise<string | undefined> {
    if (request.accountId) return request.accountId;

    const normalizedAddress = chains[chain].normalizeAddress(address);
    let connected: { accountId: string; connectedAt: number } | undefined;

    for (const [accountId, account] of Object.entries(await fetchStoredAccounts())) {
      if (account.type === 'view' || account.byChain[chain]?.address !== normalizedAddress) continue;

      const connection = await getDapp(accountId, dappUrl, uniqueId);
      if (connection && (!connected || connection.connectedAt > connected.connectedAt)) {
        connected = { accountId, connectedAt: connection.connectedAt };
      }
    }

    return connected?.accountId;
  }

  /** `signPayload` refuses these requests as well; answering here spares the user a confirmation that cannot sign. */
  private async isSmartAccountAuthorizationRequest(
    accountId: string,
    message: DappSignDataRequest<typeof this.protocolType>,
    typedDataDomain?: Record<string, unknown>,
  ): Promise<boolean> {
    const { data } = message.payload;

    if (!typedDataDomain) {
      return EVM_CHAIN_NAMES.has(message.chain) && typeof data === 'string' && canBeUserOperationHash(data);
    }

    const account = await fetchStoredChainAccount(accountId, message.chain);

    return isOwnTypedDataDomain(typedDataDomain, account.byChain[message.chain].address);
  }

  private async rejectTypedData(
    message: DappSignDataRequest<typeof this.protocolType>,
    errorMessage: string,
  ): Promise<DappMethodResult<typeof this.protocolType>> {
    logDebug('walletConnect:signData:invalidTypedData', { chain: message.chain, msgId: message.id });

    const error = { code: -32602, message: errorMessage };

    if (message.payload.topic && !message.payload.isSessionAuthenticate) {
      this.markSessionRequestFailed(
        message.payload.topic,
        message.id,
        new ApiBaseError(errorMessage, ApiCommonError.Unexpected),
      );

      try {
        await this.walletKit.respondSessionRequest({
          topic: message.payload.topic,
          response: { id: Number(message.id), jsonrpc: '2.0', error },
        });
      } catch (respondErr) {
        logDebugError('walletConnect:signData:respondSessionRequest', respondErr);
      }
    }

    return { success: false, error };
  }

  async proxyEvmRpc(
    request: ApiDappRequest,
    message: DappEvmRpcProxyRequest,
  ): Promise<DappEvmRpcProxyResult> {
    if (!READONLY_EVM_RPC_METHODS.has(message.method)) {
      return {
        success: false,
        error: { code: -32601, message: `Method not in readonly proxy whitelist: ${message.method}` },
      };
    }
    if (!EVM_CHAIN_NAMES.has(message.chain)) {
      return {
        success: false,
        error: { code: -32602, message: `Not an EVM chain: ${message.chain}` },
      };
    }
    try {
      const { accountId } = await ensureRequestParams(request);
      const { network } = parseAccountId(accountId);
      const provider = getEvmProvider(network, message.chain as EVMChain);
      const params = Array.isArray(message.params) ? message.params : [];
      const result = await provider.send(message.method, params);
      return { success: true, result };
    } catch (err) {
      logDebugError('walletConnect:proxyEvmRpc', err);
      const code = (err as { code?: number })?.code ?? -32603;
      const errMessage = (err as { message?: string })?.message ?? 'RPC error';
      return { success: false, error: { code, message: errMessage } };
    }
  }

  async getWalletCapabilities(
    id: number,
    params: string[],
    accountId: string,
    topic: string,
    namespace: ChainId,
    chainId: string,
  ): Promise<void> {
    const requestedAddress = params[0];

    const account = await fetchStoredChainAccount(accountId, namespace.chain);

    const walletAddress = account.byChain[namespace.chain].address;

    if (requestedAddress.toLowerCase() !== walletAddress.toLowerCase()) {
      await this.walletKit.respondSessionRequest({
        topic,
        response: {
          id,
          jsonrpc: '2.0',
          error: {
            code: 4100,
            message: 'Unauthorized',
          },
        },
      });
      return;
    }

    const chainIdHexList = params[1];
    let queriedHexChainIds: string[];

    if (Array.isArray(chainIdHexList) && chainIdHexList.length > 0) {
      try {
        queriedHexChainIds = chainIdHexList.map((e) => {
          if (typeof e !== 'string') {
            throw new Error('invalid');
          }
          return normalizeEip155HexChainId(e);
        });
      } catch {
        await this.walletKit.respondSessionRequest({
          topic,
          response: {
            id,
            jsonrpc: '2.0',
            error: {
              code: -32602,
              message: 'Invalid params: invalid chain id',
            },
          },
        });
        return;
      }
    } else {
      queriedHexChainIds = [caip2ToHexChainId(chainId)];
    }

    // TODO: set actual capabilities
    const result: Record<string, WalletCapabilities> = {};

    for (const hex of queriedHexChainIds) {
      const caip2 = hexToEip155Caip2(hex);
      if (!EVM_CHAIN_IDS[caip2]) {
        continue;
      }
      result[hex] = {
        atomic: { status: 'unsupported' },
      };
    }

    await this.walletKit.respondSessionRequest({
      topic,
      response: {
        id,
        jsonrpc: '2.0',
        result,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // DappProtocolAdapter: Deep Link Handling
  // ---------------------------------------------------------------------------

  canHandleDeepLink(url: string): boolean {
    return Boolean(parseWalletConnectDeeplink(url)) || isPaymentLink(url);
  }

  async handleDeepLink(
    url: string,
    shouldReturnToDapp?: boolean,
  ): Promise<string | undefined> {
    try {
      if (isPaymentLink(url)) {
        await this.processPayment(url);
      } else {
        const deeplink = parseWalletConnectDeeplink(url);
        if (deeplink) {
          const sessionExists = Boolean(this.walletKit.getActiveSessions()[deeplink.topic]);

          const requestKey = getWalletConnectRequestKey(deeplink, sessionExists);
          if (shouldReturnToDapp) {
            this.pendingReturnRequest = {
              key: requestKey,
              shouldReturn: !deeplink.isLinkModeRequest,
            };
          } else if (this.pendingReturnRequest?.key === requestKey) {
            this.pendingReturnRequest = undefined;
          }

          if (deeplink.message) {
            if (sessionExists) {
              await this.walletKit.engine.signClient.session.update(deeplink.topic, {
                transportType: 'link_mode',
              });
            }

            this.walletKit.core.dispatchEnvelope({
              topic: deeplink.topic,
              message: deeplink.message,
              sessionExists,
            });
          }
        }

        if (!deeplink || deeplink.shouldPair) {
          try {
            await this.walletKit.pair({ uri: url });
          } catch (err) {
            this.markReturnRequestFailed(deeplink?.requestKey ?? '', err);
            const pendingReturnRequest = this.pendingReturnRequest;
            if (
              pendingReturnRequest
              && pendingReturnRequest.key === deeplink?.requestKey
              && !pendingReturnRequest.promiseId
            ) {
              this.pendingReturnRequest = undefined;
            }
            throw err;
          }
        }
      }
    } catch (err) {
      logDebugError('walletConnect:handleDeepLink', err);
    }
    return undefined;
  }

  async processPayment(paymentLink: string, accountId?: string) {
    try {
      const resolvedAccountId = accountId ?? await getCurrentAccountIdOrFail();
      await this.openExtensionPopup(true);

      const payAccounts = await buildPayAccounts(resolvedAccountId);
      let selectedOption: PaymentOption;
      let paymentId: string;

      if (payAccounts.length === 0) {
        const fakePayAccounts = await buildPayAccounts(resolvedAccountId, true);

        const previewOptions = await this.walletKit.pay.getPaymentOptions({
          paymentLink,
          accounts: fakePayAccounts,
          includePaymentInfo: true,
        });

        if ('resultInfo' in previewOptions && previewOptions.resultInfo) {
          logDebug('walletConnect:processPayment:alreadyCompleted', { paymentId: previewOptions.paymentId });

          return previewOptions;
        }

        ({ option: selectedOption, paymentId } = await this.showPayOptionSelection(
          paymentLink,
          resolvedAccountId,
          previewOptions.paymentId,
          [],
          buildPayMerchant(previewOptions.info?.merchant),
          previewOptions.info,
          true,
        ));
      } else {
        const options = await this.walletKit.pay.getPaymentOptions({
          paymentLink,
          accounts: payAccounts,
          includePaymentInfo: true,
        });

        if ('resultInfo' in options && options.resultInfo) {
          logDebug('walletConnect:processPayment:alreadyCompleted', { paymentId: options.paymentId });

          return options;
        }

        if (options.info?.expiresAt && options.info.expiresAt * 1000 < Date.now()) {
          throw new Error('Payment has expired');
        }

        ({ option: selectedOption, paymentId } = await this.showPayOptionSelection(
          paymentLink,
          resolvedAccountId,
          options.paymentId,
          options.options,
          buildPayMerchant(options.info?.merchant),
          options.info,
        ));
      }

      const payAccountId = this.activePayContext!.accountId;

      const operationChain = parsePayOptionChain(selectedOption.account);

      if (!operationChain) {
        throw new Error('Unsupported payment chain');
      }

      // The user confirms a Ledger payment on the device, which takes as long as they do, so it signs a fresh quote
      const isLedger = (await fetchMaybeStoredAccount(payAccountId))?.type === 'ledger';
      if (isLedger || isPayOptionExpiring(selectedOption)) {
        ({ option: selectedOption, paymentId } = await this.refetchPayOption(paymentLink, selectedOption));
      }

      try {
        let { actions, signatures } = await this.signPayOption(paymentId, selectedOption, payAccountId, operationChain);

        // A quote that expired while the user signed is fetched and signed again. Not when signing sent a transaction,
        // such as an approval, which signing again would send twice.
        if (isPayOptionExpiring(selectedOption) && !actions.some(isPaySendAction)) {
          ({ option: selectedOption, paymentId } = await this.refetchPayOption(paymentLink, selectedOption));
          ({ actions, signatures } = await this.signPayOption(paymentId, selectedOption, payAccountId, operationChain));
        }

        if (!isPayApproval(actions)) {
          this.onUpdate({
            type: 'walletConnectPayProcessing',
            accountId: payAccountId,
            merchant: this.activePayContext!.merchant,
            operationChain,
          });
        }

        let result = await this.walletKit.pay.confirmPayment({
          paymentId,
          optionId: selectedOption.id,
          signatures,
        });

        while (!result.isFinal) {
          await pause(result.pollInMs ?? 2000);

          result = await this.walletKit.pay.confirmPayment({
            paymentId,
            optionId: selectedOption.id,
            signatures,
          });
        }

        if (result.status !== 'succeeded') {
          this.onUpdate({ type: 'walletConnectPayCloseLoading' });

          this.onUpdate({
            type: 'showError',
            error: `Payment ${result.status}`,
          });

          throw new Error(`Payment ${result.status}`);
        }

        this.onUpdate({
          type: 'walletConnectPayPaymentComplete',
          accountId: payAccountId,
          merchant: this.activePayContext!.merchant,
          operationChain,
          txId: result.info?.txId,
          paymentAmount: result.info?.optionAmount
            ? buildPayPaymentAmount(result.info.optionAmount)
            : undefined,
        });

        logDebug('walletConnect:processPayment:done', {
          paymentId,
          status: result.status,
          txId: result.info?.txId,
        });

        return result;
      } finally {
        this.activePayContext = undefined;
      }
    } catch (error) {
      logDebugError('walletConnect:processPayment', error);

      this.activePayContext = undefined;
      this.onUpdate({ type: 'walletConnectPayCloseLoading' });

      if (!isWalletConnectPayUserCancellation(error) && !isWalletConnectPayAccountSwitch(error)) {
        this.onUpdate({
          type: 'showError',
          error: error instanceof Error ? error.message : String(error),
        });
      }

      throw error;
    }
  }

  /** Pay signs and sends with the account on its own network, so every action must target that network */
  private resolvePayChainEntry(chainId: string) {
    const chainEntry = CHAIN_IDS[chainId];

    if (!chainEntry) {
      throw new Error(`Unsupported Pay chain: ${chainId}`);
    }

    if (chainEntry.network !== parseAccountId(this.activePayContext!.accountId).network) {
      throw new Error(`Pay chain ${chainId} is not on the account's network`);
    }

    return chainEntry;
  }

  /** A payment with a sign request the wallet refuses fails before its first confirmation, not after some of them. */
  private async assertPaySignDataActionsAllowed(
    actions: Awaited<ReturnType<IWalletKit['pay']['getRequiredPaymentActions']>>,
    accountId: string,
  ) {
    for (const { walletRpc: { chainId, method, params } } of actions) {
      if (!chainId.startsWith('eip155:') || !PAY_SIGN_DATA_METHODS.has(method)) continue;

      const { chain, network } = this.resolvePayChainEntry(chainId);
      const { address } = (await fetchStoredChainAccount(accountId, chain)).byChain[chain];

      this.buildPaySignDataPayload(JSON.parse(params), address, method, chain, network);
    }
  }

  /** Fetches the quote again, and its option that pays as `option` does, which the confirmation then shows */
  private async refetchPayOption(paymentLink: string, option: PaymentOption) {
    const { paymentId, options } = await this.walletKit.pay.getPaymentOptions({
      paymentLink,
      accounts: await buildPayAccounts(this.activePayContext!.accountId),
      includePaymentInfo: true,
    });

    const freshOption = options.find((candidate) => (
      candidate.amount.unit === option.amount.unit && candidate.account === option.account
    ));

    if (!freshOption) {
      throw new Error('No payment option found after refetch');
    }

    this.activePayContext = trimPayContextToSigning({ ...this.activePayContext!, paymentId }, freshOption);

    return { option: freshOption, paymentId };
  }

  /** Signs the actions that pay with the option, each once the user confirms it */
  private async signPayOption(paymentId: string, option: PaymentOption, accountId: string, operationChain: ApiChain) {
    const actions = await this.walletKit.pay.getRequiredPaymentActions({
      paymentId,
      optionId: option.id,
    });

    actions.forEach((action) => this.resolvePayChainEntry(action.walletRpc.chainId));
    await this.assertPaySignDataActionsAllowed(actions, accountId);

    if (isPayApproval(actions)) {
      return { actions, signatures: await this.signPayActionsWithApprove(actions, operationChain) };
    }

    const signatures: string[] = [];

    for (const action of actions) {
      signatures.push(await this.signPayAction(action.walletRpc));
    }

    return { actions, signatures };
  }

  private async signPayAction(action: WalletRpcAction) {
    const { chainId, method, params } = action;
    const chainEntry = this.resolvePayChainEntry(chainId);

    const parsedParams = JSON.parse(params) as unknown;
    const namespace = chainId.split(':')[0];

    switch (namespace) {
      case 'eip155':
        return this.signPayEvmAction(chainEntry.chain, chainEntry.network, method, parsedParams);
      case 'solana':
        return this.signPaySolanaAction(method, parsedParams);
      default:
        throw new Error(`Unsupported Pay namespace: ${namespace}`);
    }
  }

  private async signPayActionsWithApprove(
    actions: Awaited<ReturnType<IWalletKit['pay']['getRequiredPaymentActions']>>,
    operationChain: ApiChain,
  ): Promise<string[]> {
    const signDataAction = actions.find((action) => action.walletRpc.method === 'eth_signTypedData_v4');
    const approveAction = actions.find((action) => action.walletRpc.method === 'eth_sendTransaction');

    if (!signDataAction || !approveAction) {
      throw new Error('Invalid approve payment actions');
    }

    const signDataChainEntry = this.resolvePayChainEntry(signDataAction.walletRpc.chainId);
    const approveChainEntry = this.resolvePayChainEntry(approveAction.walletRpc.chainId);

    const signDataParams = JSON.parse(signDataAction.walletRpc.params) as unknown;
    const approveParams = JSON.parse(approveAction.walletRpc.params) as EvmTransactionParams[];

    const { signDataSignature, approveTxHash } = await this.processPaySignDataWithApprove(
      signDataChainEntry.chain,
      signDataChainEntry.network,
      signDataParams,
      approveChainEntry.chain,
      approveParams[0],
      operationChain,
    );

    return actions.map((action) => {
      switch (action.walletRpc.method) {
        case 'eth_signTypedData_v4':
          return signDataSignature;
        case 'eth_sendTransaction':
          return approveTxHash;
        default:
          throw new Error(`Unsupported Pay action in approve flow: ${action.walletRpc.method}`);
      }
    });
  }

  private async signPayEvmAction(
    chain: ApiChain,
    network: ApiNetwork,
    method: string,
    parsedParams: unknown,
  ) {
    switch (method) {
      case 'personal_sign':
      case 'eth_sign':
      case 'eth_signTypedData_v4':
        return this.processPaySignData(chain, network, parsedParams, method);
      case 'eth_signTransaction': {
        const txParams = parsedParams as EvmTransactionParams[];

        return this.processPayTransaction(
          chain,
          txParams[0],
          true,
        );
      }

      case 'eth_sendTransaction': {
        const txParams = parsedParams as EvmTransactionParams[];

        return this.processPayTransaction(
          chain,
          txParams[0],
          false,
        );
      }

      default:
        throw new Error(`Unsupported Pay EVM RPC method: ${method}`);
    }
  }

  private async signPaySolanaAction(
    method: string,
    parsedParams: unknown,
  ) {
    switch (method) {
      case 'solana_signTransaction': {
        const paramsList = parsedParams as Array<{ transaction: string }>;
        const transaction = paramsList[0]?.transaction;

        if (!transaction) {
          throw new Error('Invalid params: missing transaction');
        }

        return this.processPaySolanaTransaction(transaction);
      }

      default:
        throw new Error(`Unsupported Pay Solana RPC method: ${method}`);
    }
  }

  private async processPaySignDataWithApprove(
    signDataChain: ApiChain,
    signDataNetwork: ApiNetwork,
    signDataParams: unknown,
    approveChain: ApiChain,
    approveTxParams: EvmTransactionParams,
    operationChain: ApiChain,
  ): Promise<{ signDataSignature: string; approveTxHash: string }> {
    const ctx = this.activePayContext;

    if (!ctx) {
      throw new Error('walletConnect:processPaySignDataWithApprove: no active pay context');
    }

    const { accountId, merchant } = ctx;
    const account = await fetchStoredChainAccount(accountId, signDataChain);

    const walletAddress = account.byChain[signDataChain].address;
    const { network } = parseAccountId(accountId);

    const payloadToSign = this.buildPaySignDataPayload(
      signDataParams,
      walletAddress,
      'eth_signTypedData_v4',
      signDataChain,
      signDataNetwork,
    );

    const approveAccount = await fetchStoredChainAccount(accountId, approveChain);
    const approveWalletAddress = approveAccount.byChain[approveChain].address;
    const caip2 = getEip155Caip2ForEvmChain(approveChain as EVMChain, network);

    if (!caip2) {
      throw new Error('Unknown EVM chain/network');
    }

    const serializedTxForPreview = await resolveWalletConnectEvmSerializedTx({
      raw: approveTxParams,
      chain: approveChain as EVMChain,
      network,
      caip2,
      signerAddress: approveWalletAddress,
    });

    const { transfers: approveTransactions } = await this.chainDappSupports[approveChain]!.parseTransactionForPreview!(
      serializedTxForPreview,
      approveWalletAddress,
      network,
    );

    try {
      await this.openExtensionPopup(true);

      this.onUpdate({
        type: 'walletConnectPayLoading',
        accountId,
      });

      const { promiseId, promise } = createDappPromise();
      const approveValidUntil = Math.floor(Date.now() / 1000 + 60 * 5);

      this.onUpdate({
        type: 'walletConnectPaySignData',
        promiseId,
        accountId,
        merchant,
        operationChain: signDataChain,
        payloadToSign,
        paymentInfo: ctx.paymentInfo,
        paymentOption: ctx.paymentOption,
        containsApprove: true,
        approveOperationChain: approveChain,
        approveTransactions,
        approveValidUntil,
      });

      const result = await promise as {
        signDataSignature: string;
        signedApproveTransactions: Parameters<
          typeof confirmDappRequestSendTransaction<DappProtocolType.WalletConnect>
        >[1];
      };

      if (!Array.isArray(result.signedApproveTransactions)) {
        throw new Error('MFA confirmation is not supported for WalletConnect Pay transactions');
      }

      const signedApproveTx = result.signedApproveTransactions[0].payload.signedTx;
      if (typeof signedApproveTx !== 'string') {
        throw new Error('Invalid signed approve transaction');
      }

      this.onUpdate({
        type: 'walletConnectPayProcessing',
        accountId,
        merchant,
        operationChain,
      });

      const approveTxHash = await this.chainDappSupports[approveChain]!.sendSignedTransaction!(
        signedApproveTx,
        network,
      );

      const finalizedApproveTxHash = await this.waitForEvmTransactionFinalization(
        network,
        approveChain as EVMChain,
        approveTxHash,
      );

      return {
        signDataSignature: result.signDataSignature,
        approveTxHash: finalizedApproveTxHash,
      };
    } catch (err) {
      logDebugError('walletConnect:processPaySignDataWithApprove', err);
      this.onUpdate({ type: 'walletConnectPayCloseLoading' });

      throw err;
    }
  }

  private buildPaySignDataPayload(
    params: unknown,
    walletAddress: string,
    method: string,
    chain: ApiChain,
    network: ApiNetwork,
  ): UnifiedSignDataPayload {
    switch (method) {
      case 'eth_signTypedData_v4': {
        const [from, typedRaw] = params as EthSignTypedDataParams;

        if (chains['ethereum'].normalizeAddress(from) !== walletAddress) {
          throw new ApiUserRejectsError('Unauthorized signer address');
        }

        const typedData = parseWalletConnectTypedData(typedRaw);

        if (!typedData || !isValidTypedDataDomain(typedData.domain)) {
          throw new Error('Invalid typed data');
        }

        if (!isTypedDataDomainOnChain(typedData.domain, network, chain as EVMChain)) {
          throw new Error(TYPED_DATA_CHAIN_MISMATCH_MESSAGE);
        }

        if (isOwnTypedDataDomain(typedData.domain, walletAddress)) {
          throw new Error(SMART_ACCOUNT_AUTHORIZATION_MESSAGE);
        }

        const eip712 = getSignedWalletConnectTypedData(typedData);

        if (!eip712) {
          throw new Error('Invalid typed data');
        }

        return {
          type: 'eip712',
          domain: eip712.domain,
          types: { ...eip712.types, EIP712Domain: buildTypedDataDomainType(eip712.domain) },
          primaryType: eip712.primaryType,
          message: eip712.message,
          network,
        };
      }

      case 'personal_sign': {
        const [messageHex, from] = params as PersonalSignParams;

        if (chains['ethereum'].normalizeAddress(from) !== walletAddress) {
          throw new ApiUserRejectsError('Unauthorized signer address');
        }

        if (canBeUserOperationHash(messageHex)) {
          throw new Error(SMART_ACCOUNT_AUTHORIZATION_MESSAGE);
        }

        return {
          type: 'binary',
          bytes: messageHex,
        };
      }

      case 'eth_sign': {
        const [from, dataHex] = params as EthSignParams;

        if (chains['ethereum'].normalizeAddress(from) !== walletAddress) {
          throw new ApiUserRejectsError('Unauthorized signer address');
        }

        if (canBeUserOperationHash(dataHex)) {
          throw new Error(SMART_ACCOUNT_AUTHORIZATION_MESSAGE);
        }

        return {
          type: 'binary',
          bytes: dataHex,
        };
      }

      default:
        throw new Error(`Unsupported Pay sign method: ${method}`);
    }
  }

  private async waitForEvmTransactionFinalization(
    network: ApiNetwork,
    chain: EVMChain,
    txHash: string,
  ): Promise<string> {
    const provider = getEvmProvider(network, chain);
    const startedAt = Date.now();

    while (Date.now() - startedAt < EVM_TX_FINALIZATION_TIMEOUT_MS) {
      const transaction = await provider.getTransaction(txHash);

      if (transaction?.blockNumber) {
        return txHash;
      }

      await pause(EVM_TX_FINALIZATION_POLL_MS);
    }

    throw new Error('Transaction finalization timeout');
  }

  private async processPaySignData(
    chain: ApiChain,
    network: ApiNetwork,
    params: unknown,
    method: string,
  ): Promise<string> {
    const ctx = this.activePayContext;

    if (!ctx) {
      throw new Error('walletConnect:processPaySignData: no active pay context');
    }

    const { accountId, merchant } = ctx;
    const account = await fetchStoredChainAccount(accountId, chain);
    const walletAddress = account.byChain[chain].address;
    const payloadToSign = this.buildPaySignDataPayload(params, walletAddress, method, chain, network);

    try {
      await this.openExtensionPopup(true);

      this.onUpdate({
        type: 'walletConnectPayLoading',
        accountId,
      });

      const { promiseId, promise } = createDappPromise();

      this.onUpdate({
        type: 'walletConnectPaySignData',
        promiseId,
        accountId,
        merchant,
        operationChain: chain,
        payloadToSign,
        paymentInfo: ctx.paymentInfo,
        paymentOption: ctx.paymentOption,
      });

      const result: Parameters<typeof confirmDappRequestSignData<typeof this.protocolType>>[1] = await promise;

      return result.result.signature;
    } catch (err) {
      logDebugError('walletConnect:processPaySignData', err);

      this.onUpdate({ type: 'walletConnectPayCloseLoading' });

      throw err;
    }
  }

  private async processPayTransaction(
    chain: ApiChain,
    txParams: EvmTransactionParams,
    isSignOnly: boolean,
  ): Promise<string> {
    const ctx = this.activePayContext;

    if (!ctx) {
      throw new Error('walletConnect:processPayTransaction: no active pay context');
    }

    const { accountId, merchant } = ctx;
    const account = await fetchStoredChainAccount(accountId, chain);
    const walletAddress = account.byChain[chain].address;
    const { network } = parseAccountId(accountId);

    try {
      const caip2 = getEip155Caip2ForEvmChain(chain as EVMChain, network);

      if (!caip2) {
        throw new Error('Unknown EVM chain/network');
      }

      const serializedTxForPreview = await resolveWalletConnectEvmSerializedTx({
        raw: txParams,
        chain: chain as EVMChain,
        network,
        caip2,
        signerAddress: walletAddress,
      });

      await this.openExtensionPopup(true);

      this.onUpdate({
        type: 'walletConnectPayLoading',
        accountId,
      });

      const { transfers, emulation } = await this.chainDappSupports[chain]!.parseTransactionForPreview!(
        serializedTxForPreview,
        walletAddress,
        network,
      );

      const { promiseId, promise } = createDappPromise();

      this.onUpdate({
        type: 'walletConnectPaySignTransaction',
        promiseId,
        accountId,
        merchant,
        operationChain: chain,
        transactions: transfers,
        emulation,
        paymentInfo: ctx.paymentInfo,
        paymentOption: ctx.paymentOption,
        validUntil: Math.floor(Date.now() / 1000 + 60 * 5),
        isSignOnly,
        isLegacyOutput: isSignOnly,
      });

      const signedTransactions: Parameters<
        typeof confirmDappRequestSendTransaction<typeof this.protocolType>
      >[1] = await promise;

      if (!Array.isArray(signedTransactions)) {
        throw new Error('MFA confirmation is not supported for WalletConnect Pay transactions');
      }

      if (!isSignOnly) {
        const sentTransaction = await this.chainDappSupports[chain]!.sendSignedTransaction!(
          signedTransactions[0].payload.signedTx,
          network,
        );

        return sentTransaction;
      }

      return signedTransactions[0].payload.signature;
    } catch (err) {
      logDebugError('walletConnect:processPayTransaction', err);
      this.onUpdate({ type: 'walletConnectPayCloseLoading' });
      throw err;
    }
  }

  private async processPaySolanaTransaction(
    transaction: string,
  ): Promise<string> {
    const ctx = this.activePayContext;

    if (!ctx) {
      throw new Error('walletConnect:processPaySolanaTransaction: no active pay context');
    }

    const { accountId, merchant } = ctx;
    const chain: ApiChain = 'solana';
    const account = await fetchStoredChainAccount(accountId, chain);
    const walletAddress = account.byChain[chain].address;
    const { network } = parseAccountId(accountId);

    try {
      await this.openExtensionPopup(true);

      this.onUpdate({
        type: 'walletConnectPayLoading',
        accountId,
      });

      const { transfers, emulation } = await this.chainDappSupports[chain]!.parseTransactionForPreview!(
        transaction,
        walletAddress,
        network,
      );

      const { promiseId, promise } = createDappPromise();

      this.onUpdate({
        type: 'walletConnectPaySignTransaction',
        promiseId,
        accountId,
        merchant,
        operationChain: chain,
        transactions: transfers,
        emulation,
        paymentInfo: ctx.paymentInfo,
        paymentOption: ctx.paymentOption,
        validUntil: Math.floor(Date.now() / 1000 + 60 * 5),
        isSignOnly: true,
        isLegacyOutput: false,
        shouldHideTransfers: true,
      });

      const signedTransactions: Parameters<
        typeof confirmDappRequestSendTransaction<typeof this.protocolType>
      >[1] = await promise;

      if (!Array.isArray(signedTransactions)) {
        throw new Error('MFA confirmation is not supported for WalletConnect Pay transactions');
      }

      return signedTransactions[0].payload.signedTx;
    } catch (err) {
      logDebugError('walletConnect:processPaySolanaTransaction', err);
      this.onUpdate({ type: 'walletConnectPayCloseLoading' });

      throw err;
    }
  }

  async refreshPayOptionSelection(paymentLink: string, accountId: string, promiseId: string) {
    if (this.activePayContext?.promiseId !== promiseId) {
      return;
    }

    this.activePayContext.accountId = accountId;

    const payAccounts = await buildPayAccounts(accountId);

    if (payAccounts.length === 0) {
      this.activePayContext.paymentOptions = [];

      this.onUpdate({
        type: 'walletConnectPayOptionSelection',
        promiseId,
        paymentLink,
        accountId,
        merchant: this.activePayContext.merchant,
        paymentInfo: this.activePayContext.paymentInfo,
        options: [],
        isLoading: false,
        shouldSwitchWallet: true,
      });

      return;
    }

    const options = await this.walletKit.pay.getPaymentOptions({
      paymentLink,
      accounts: payAccounts,
      includePaymentInfo: true,
    });

    if ('resultInfo' in options && options.resultInfo) {
      logDebug('walletConnect:processPayment:alreadyCompleted', { paymentId: options.paymentId });
      return;
    }

    this.activePayContext.paymentId = options.paymentId;
    this.activePayContext.paymentOptions = options.options;
    this.activePayContext.merchant = buildPayMerchant(options.info?.merchant);
    this.activePayContext.paymentInfo = buildPayPaymentInfo(options.info);

    this.onUpdate({
      type: 'walletConnectPayOptionSelection',
      promiseId,
      paymentLink,
      accountId,
      merchant: this.activePayContext.merchant,
      paymentInfo: this.activePayContext.paymentInfo,
      options: options.options.map((option) => mapPayPaymentOption(option)),
      isLoading: false,
      shouldSwitchWallet: false,
    });
  }

  private async showPayOptionSelection(
    paymentLink: string,
    accountId: string,
    paymentId: string,
    paymentOptions: PaymentOption[],
    merchant: WcPayMerchant,
    paymentInfo?: Pick<PaymentInfo, 'expiresAt' | 'amount'>,
    shouldSwitchWallet = false,
  ): Promise<{ option: PaymentOption; paymentId: string }> {
    const { promiseId, promise } = createDappPromise();

    const normalizedPaymentInfo = buildPayPaymentInfo(paymentInfo);

    this.activePayContext = {
      accountId,
      paymentId,
      merchant,
      paymentInfo: normalizedPaymentInfo,
      promiseId,
      paymentLink,
      paymentOptions,
    };

    this.onUpdate({
      type: 'walletConnectPayOptionSelection',
      promiseId,
      paymentLink,
      accountId,
      merchant,
      paymentInfo: normalizedPaymentInfo,
      options: paymentOptions.map((option) => mapPayPaymentOption(option)),
      isLoading: false,
      shouldSwitchWallet,
    });

    try {
      const optionId = await promise;
      const selectedOption = this.activePayContext.paymentOptions?.find((option) => option.id === optionId);

      if (!selectedOption) {
        throw new Error('Invalid payment option selected');
      }

      this.activePayContext = trimPayContextToSigning(this.activePayContext, selectedOption);

      if (selectedOption.collectData?.url) {
        await this.showPayDataCollection(selectedOption.collectData.url);
      }

      return {
        option: selectedOption,
        paymentId: this.activePayContext.paymentId,
      };
    } catch (error) {
      this.activePayContext = undefined;

      throw error;
    } finally {
      this.onUpdate({ type: 'walletConnectPayOptionSelectionComplete' });
    }
  }

  private async showPayDataCollection(url: string): Promise<void> {
    if (!checkIsKycUrlAllowed(url)) {
      throw new Error('Invalid WalletConnect Pay collect URL');
    }

    const { promiseId, promise } = createDappPromise();

    this.onUpdate({ type: 'walletConnectPayDataCollection', promiseId, url });

    try {
      await promise;
    } finally {
      this.onUpdate({ type: 'walletConnectPayDataCollectionComplete' });
    }
  }

  private async openExtensionPopup(force?: boolean) {
    if (!IS_EXTENSION || (!force && isUpdaterAlive(this.onUpdate))) {
      return false;
    }

    await callHook('onWindowNeeded');

    return true;
  }
}

/** Whether the quote of the option has expired, or expires before the requests that use it would end */
function isPayOptionExpiring(option: PaymentOption) {
  if (!option.expiresAt) return false;

  return option.expiresAt * 1000 - PAY_QUOTE_EXPIRY_MARGIN_MS < Date.now();
}

/** Whether the action sends a transaction, rather than only signing */
function isPaySendAction(action: { walletRpc: Pick<WalletRpcAction, 'method'> }) {
  return action.walletRpc.method === 'eth_sendTransaction';
}

/** Whether the payment sends an approval before signing the rest */
function isPayApproval(actions: { walletRpc: Pick<WalletRpcAction, 'method'> }[]) {
  return actions.length > 1 && actions.some(isPaySendAction);
}

// =============================================================================
// Factory
// =============================================================================

let adapterInstance: WalletConnectAdapter | undefined;

/**
 * Get or create the WalletConnect adapter instance.
 */
export function getWalletConnectAdapter(): DappProtocolAdapter {
  if (!adapterInstance) {
    adapterInstance = new WalletConnectAdapter();
  }
  return adapterInstance;
}

/**
 * Create a new WalletConnect adapter instance (for testing).
 */
export function createWalletConnectAdapter(): DappProtocolAdapter {
  return new WalletConnectAdapter();
}
