import type { EVMChain } from '../../types';
import type { ChainSdk } from '../../types/chains';
import { DappProtocolType } from '../../dappProtocols/types';

import { fetchActivityDetails, fetchActivitySlice, fetchCrossChainActivitySlice } from './activities';
import { normalizeAddress } from './address';
import { fetchEvmWalletPermissions, revokeEvmWalletPermission } from './approvals';
import {
  createSubWalletFromDerivation,
  fetchPrivateKeyString,
  getWalletFromAddress,
  getWalletFromBip39Seed,
  getWalletFromPrivateKey,
} from './auth';
import { EVM_DERIVATION_PATHS } from './constants';
import { signDappData, signDappTransfers } from './dapp';
import { parseTransactionForPreview } from './emulation';
import { getIsLedgerAppOpen, getWalletsFromLedgerAndLoadBalance, verifyLedgerWalletAddress } from './hardware';
import {
  checkNftOwnership,
  checkNftTransferDraft,
  getAccountNfts,
  streamAllAccountNfts,
  submitNftTransfers,
} from './nfts';
import { estimatePerpsDepositNetworkFee, estimatePerpsOriginRollupFee } from './perps';
import { setupActivePolling, setupInactivePolling } from './polling';
import { isProviderPaymentPending } from './providerPayment';
import { buildOnchainSwapTransfer, resolveSwapNeedsBatch, submitOnchainSwapTransfer } from './swap';
import { estimateEvmSwapNativeFee } from './swapNativeFee';
import { fetchTransactionById } from './transactionInfo';
import {
  checkTransactionDraft,
  estimateEvmSwapDiesel,
  fetchEstimateDiesel,
  sendSignedTransaction,
  submitGasfullTransfer,
  submitGaslessTransfer,
} from './transfer';
import {
  fetchAccountBalances, fetchCrosschainAccountBalances, fetchTokenDecimals, getAddressInfo, getWalletBalance,
} from './wallet';

type OmitFirstArg<F extends (...args: any) => any> =
  Parameters<F> extends [any, ...infer Rest]
    ? (...args: Rest) => ReturnType<F>
    : never;

function notSupported(): never {
  throw new Error('Not supported in EVM');
}

class EVMChainSdk<T extends EVMChain> implements ChainSdk<T> {
  constructor(private readonly chain: T) {}

  #bindChain<F extends (chain: T, ...args: any[]) => any>(fn: F): OmitFirstArg<F> {
    return ((...args: any[]) => fn(this.chain, ...args)) as OmitFirstArg<F>;
  }

  getAddressInfo = this.#bindChain(getAddressInfo);

  crosschain = {
    fetchCrossChainActivitySlice,
    fetchCrosschainAccountAssets: fetchCrosschainAccountBalances,
  };

  fetchActivitySlice = this.#bindChain(fetchActivitySlice);
  fetchActivityDetails = fetchActivityDetails;

  decryptComment = notSupported;

  normalizeAddress = normalizeAddress;
  getDefaultDerivation = () => ({ path: EVM_DERIVATION_PATHS.default, index: 0, label: 'default' });
  getWalletFromBip39Seed = this.#bindChain(getWalletFromBip39Seed);
  getWalletFromPrivateKey = getWalletFromPrivateKey;
  getWalletFromAddress = this.#bindChain(getWalletFromAddress);

  getWalletBalance = this.#bindChain(getWalletBalance);
  getWalletAssets = this.#bindChain(fetchAccountBalances);

  getWalletsFromLedgerAndLoadBalance = this.#bindChain(getWalletsFromLedgerAndLoadBalance);

  createSubWalletFromDerivation = this.#bindChain(createSubWalletFromDerivation<T>);

  setupActivePolling = this.#bindChain(setupActivePolling);
  setupInactivePolling = this.#bindChain(setupInactivePolling);

  fetchTokenDecimals = this.#bindChain(fetchTokenDecimals);
  fetchToken = notSupported;
  importToken = notSupported;

  checkTransactionDraft = this.#bindChain(checkTransactionDraft);

  fetchEstimateDiesel = this.#bindChain(fetchEstimateDiesel);

  submitGasfullTransfer = this.#bindChain(submitGasfullTransfer);

  submitGaslessTransfer = this.#bindChain(submitGaslessTransfer);
  verifyLedgerWalletAddress = this.#bindChain(verifyLedgerWalletAddress);

  buildOnchainSwapTransfer = this.#bindChain(buildOnchainSwapTransfer);
  submitOnchainSwapTransfer = this.#bindChain(submitOnchainSwapTransfer);
  resolveSwapNeedsBatch = this.#bindChain(resolveSwapNeedsBatch);
  estimateSwapDiesel = this.#bindChain(estimateEvmSwapDiesel);
  estimateSwapNativeFee = this.#bindChain(estimateEvmSwapNativeFee);

  fetchPrivateKeyString = this.#bindChain(fetchPrivateKeyString);

  getIsLedgerAppOpen = getIsLedgerAppOpen;

  fetchTransactionById = this.#bindChain(fetchTransactionById);

  dapp = {
    supportedProtocols: [DappProtocolType.WalletConnect],
    signDappData: this.#bindChain(signDappData),
    signDappTransfers: this.#bindChain(signDappTransfers),
    parseTransactionForPreview: this.#bindChain(parseTransactionForPreview),
    sendSignedTransaction: this.#bindChain(sendSignedTransaction),
  };

  getAccountNfts = this.#bindChain(getAccountNfts);
  streamAllAccountNfts = this.#bindChain(streamAllAccountNfts);
  checkNftTransferDraft = this.#bindChain(checkNftTransferDraft);
  submitNftTransfers = this.#bindChain(submitNftTransfers);
  checkNftOwnership = this.#bindChain(checkNftOwnership);

  fetchWalletPermissions = this.#bindChain(fetchEvmWalletPermissions);

  revokeWalletPermission = this.#bindChain(revokeEvmWalletPermission);

  fetchWalletPlugins = notSupported;

  isProviderPaymentPending = this.#bindChain(isProviderPaymentPending);
  estimatePerpsDepositNetworkFee = this.#bindChain(estimatePerpsDepositNetworkFee);
  estimatePerpsOriginRollupFee = this.#bindChain(estimatePerpsOriginRollupFee);
}

export default EVMChainSdk;
