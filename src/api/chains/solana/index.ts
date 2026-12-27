import type { ChainSdk } from '../../types/chains';
import { DappProtocolType } from '../../dappProtocols/types';

import { DIESEL_NOT_AVAILABLE } from '../../common/other';
import { fetchActivityDetails, fetchActivitySlice } from './activities';
import { normalizeAddress } from './address';
import {
  fetchPrivateKeyString,
  getWalletFromAddress,
  getWalletFromBip39Seed,
  getWalletFromPrivateKey,
} from './auth';
import { SOLANA_DERIVATION_PATHS } from './constants';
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
import { setupActivePolling, setupInactivePolling } from './polling';
import { getSignDataRefusal } from './signData';
import { buildOnchainSwapTransfer, submitOnchainSwapTransfer } from './swap';
import { fetchTransactionById } from './transactionInfo';
import {
  checkTransactionDraft,
  fetchEstimateDiesel,
  isProviderPaymentPending,
  sendSignedTransaction,
  submitGasfullTransfer,
  submitGaslessTransfer,
} from './transfer';
import { fetchAccountAssets, fetchTokenDecimals, getAddressInfo, getWalletBalance } from './wallet';

function notSupported(): never {
  throw new Error('Not supported in Solana');
}

const solanaSdk: ChainSdk<'solana'> = {
  fetchActivitySlice,
  crosschain: undefined,
  fetchActivityDetails,
  decryptComment: notSupported,
  normalizeAddress,
  getDefaultDerivation: () => ({ path: SOLANA_DERIVATION_PATHS.phantom, index: 0, label: 'phantom' }),
  getWalletFromBip39Seed,
  getWalletFromPrivateKey,
  getWalletFromAddress,
  getWalletsFromLedgerAndLoadBalance,
  setupActivePolling,
  setupInactivePolling,
  fetchTokenDecimals,
  fetchToken: notSupported,
  importToken: notSupported,
  checkTransactionDraft,
  fetchEstimateDiesel,
  submitGasfullTransfer,
  submitGaslessTransfer,
  buildOnchainSwapTransfer,
  submitOnchainSwapTransfer,
  resolveSwapNeedsBatch: () => false,
  estimateSwapDiesel: () => DIESEL_NOT_AVAILABLE,
  getAddressInfo,
  getWalletBalance,
  getWalletAssets: fetchAccountAssets,
  verifyLedgerWalletAddress,
  fetchPrivateKeyString,
  getIsLedgerAppOpen,
  fetchTransactionById,
  dapp: {
    supportedProtocols: [DappProtocolType.WalletConnect],
    signDappData,
    getSignDataRefusal,
    signDappTransfers,
    parseTransactionForPreview,
    sendSignedTransaction,
  },
  getAccountNfts,
  streamAllAccountNfts,
  checkNftTransferDraft,
  submitNftTransfers,
  checkNftOwnership,
  fetchWalletPermissions: notSupported,
  revokeWalletPermission: notSupported,
  fetchWalletPlugins: notSupported,
  isProviderPaymentPending,
  estimatePerpsDepositNetworkFee: notSupported,
};

export default solanaSdk;
