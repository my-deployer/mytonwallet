import type { ChainSdk } from '../../types/chains';

import { DIESEL_NOT_AVAILABLE } from '../../common/other';
import { fetchActivityDetails, fetchActivitySlice } from './activities';
import { normalizeAddress } from './address';
import {
  fetchPrivateKeyString,
  getWalletFromAddress,
  getWalletFromBip39Seed,
  getWalletFromPrivateKey,
} from './auth';
import { TRON_BIP39_PATH } from './constants';
import { getIsLedgerAppOpen, getWalletsFromLedgerAndLoadBalance, verifyLedgerWalletAddress } from './hardware';
import { setupActivePolling, setupInactivePolling } from './polling';
import { fetchTransactionById } from './transactionInfo';
import {
  checkTransactionDraft, fetchEstimateDiesel, isProviderPaymentPending, submitGasfullTransfer,
} from './transfer';
import { fetchTokenDecimals, getAddressInfo, getWalletAssets, getWalletBalance } from './wallet';

function notSupported(): never {
  throw new Error('Not supported in Tron');
}

const tronSdk: ChainSdk<'tron'> = {
  fetchActivitySlice,
  crosschain: undefined,
  fetchActivityDetails,
  decryptComment: notSupported,
  normalizeAddress,
  getDefaultDerivation: () => ({ path: TRON_BIP39_PATH, index: 0 }),
  getWalletFromBip39Seed,
  getWalletFromPrivateKey,
  getWalletFromAddress,
  // A note for the future implementation:
  // In contrast to TON, Tron doesn't allow loading balances of multiple wallets in 1 request. Loading a wallet from
  getWalletsFromLedgerAndLoadBalance,
  setupActivePolling,
  setupInactivePolling,
  fetchTokenDecimals,
  fetchToken: notSupported,
  importToken: notSupported,
  checkTransactionDraft,
  fetchEstimateDiesel,
  submitGasfullTransfer,
  submitGaslessTransfer: notSupported,
  buildOnchainSwapTransfer: notSupported,
  submitOnchainSwapTransfer: notSupported,
  resolveSwapNeedsBatch: () => false,
  estimateSwapDiesel: () => DIESEL_NOT_AVAILABLE,
  getAddressInfo,
  getWalletBalance,
  getWalletAssets,
  verifyLedgerWalletAddress,
  fetchPrivateKeyString,
  getIsLedgerAppOpen,
  fetchTransactionById,
  dapp: undefined,
  getAccountNfts: notSupported,
  streamAllAccountNfts: notSupported,
  checkNftTransferDraft: notSupported,
  submitNftTransfers: notSupported,
  checkNftOwnership: notSupported,
  fetchWalletPermissions: notSupported,
  revokeWalletPermission: notSupported,
  fetchWalletPlugins: notSupported,
  isProviderPaymentPending,
  estimatePerpsDepositNetworkFee: notSupported,
};

export default tronSdk;
