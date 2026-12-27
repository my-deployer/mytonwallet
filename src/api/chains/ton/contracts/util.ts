import { Address } from '@ton/core';
import { Cell, Dictionary } from '@ton/core';

import type { FetchDemand } from '../../../../util/fetchDemand';
import type { ApiTonExtensionState } from '../../../types';
import type { ApiNetwork } from '../../../types/misc';

import { MFA_EXTENSION_CODE_HASH, MFA_MASTER_ADDRESS } from '../../../../config';
import { raceWithAbortSignal, throwIfAborted } from '../../../../util/abortSignal';
import { getTonClient } from '../util/tonCore';
import { ApiServerError } from '../../../errors';
import { isBackendTransportEnabled } from '../../../transport/config';
import { KnownContracts } from '../constants';
import { getW5WalletExtensionAddresses } from '../wallet';

import { getBackendTransportSdk } from '../../../transport/BackendTransportSdk';
import { getContractCode } from './MfaExtension';
import { MfaMaster } from './MfaMaster';

export async function resolveMfaExtensionAddress(
  network: ApiNetwork,
  walletAddress: Address,
  signal?: AbortSignal,
) {
  if (isBackendTransportEnabled()) {
    return raceWithAbortSignal(
      () => getBackendTransportSdk(network).ton.resolveMfaExtensionAddress({
        network,
        walletAddress: walletAddress.toString(),
      }),
      signal,
    );
  }

  const extensions = await getW5WalletExtensionAddresses(network, walletAddress.toString(), signal);

  let readError: Error | undefined;
  for (const extension of extensions) {
    try {
      const isMfa = await isMfaExtension(network, extension, signal);
      if (isMfa) return extension;
      if (isMfa === undefined) readError ??= new Error('Extension code is unavailable');
    } catch (err) {
      throwIfAborted(signal);
      readError = err instanceof Error ? err : new Error(String(err));
    }
  }
  if (readError) throw readError;
  return undefined;
}

export async function fetchWalletExtensionState(
  network: ApiNetwork,
  walletAddress: string,
  signal?: AbortSignal,
): Promise<ApiTonExtensionState> {
  const info = await raceWithAbortSignal(() => getTonClient(network).getAddressInfo(walletAddress), signal);
  if (info.state === 'uninitialized') {
    return { hasUnknownExtension: false, isSignatureAllowed: true };
  }
  if (info.state !== 'active') throw new Error('Wallet state is unavailable');
  const isOtherWallet = info.code && Cell.fromBase64(info.code).hash().toString('hex') !== KnownContracts.W5.hash;
  if (isOtherWallet) return { hasUnknownExtension: false, isSignatureAllowed: true };
  if (!info.code || !info.data) throw new Error('Wallet code or data is unavailable');

  // W5R1 stores the global signature flag and the extension dictionary in the same state
  const data = Cell.fromBase64(info.data).beginParse();
  const isSignatureAllowed = data.loadBoolean();
  data.skip(32 + 32 + 256);
  const extensions = data.loadDict(Dictionary.Keys.BigUint(256), Dictionary.Values.BigInt(1));
  data.endParse();
  const workchain = Address.parse(walletAddress).workChain;
  const addresses = extensions.keys().map((key) => `${workchain}:${key.toString(16).padStart(64, '0')}`);
  let hasUnreadExtension = false;
  for (const extension of addresses) {
    try {
      const isMfa = await isMfaExtension(network, extension, signal);
      if (isMfa === false) {
        return { hasUnknownExtension: true, isSignatureAllowed };
      }
      hasUnreadExtension ||= isMfa === undefined;
    } catch (err) {
      throwIfAborted(signal);
      hasUnreadExtension = true;
    }
  }
  if (hasUnreadExtension) throw new Error('Extension code is unavailable');
  return { hasUnknownExtension: false, isSignatureAllowed };
}

async function isMfaExtension(network: ApiNetwork, extension: string, signal?: AbortSignal) {
  const { code, state } = await raceWithAbortSignal(
    () => getTonClient(network).getAddressInfo(extension), signal,
  );
  // An undeployed extension remains authorized and can later deploy arbitrary code
  if (state === 'uninitialized') return false;
  if (state !== 'active' || !code) return undefined;
  const codeHash = Cell.fromBase64(code).hash();
  return codeHash.equals(getContractCode().hash())
    || codeHash.equals(Buffer.from(MFA_EXTENSION_CODE_HASH, 'hex'));
}

export async function getMfaExtensionSeqno(
  network: ApiNetwork,
  extensionAddress: string,
  signal?: AbortSignal,
  demand?: FetchDemand,
) {
  const client = getTonClient(network, demand);
  const { stack, exit_code } = await raceWithAbortSignal(
    () => client.runMethodWithError(Address.parse(extensionAddress), 'get_seqno'),
    signal,
  );
  if (exit_code !== 0) {
    throw new ApiServerError(
      `MFA extension is not available (exit_code: ${exit_code}). Try reinstalling MFA.`,
      400,
    );
  }
  return stack.readNumber();
}

export function getMfaFees(network: ApiNetwork, forwardMsg: Cell, actions: number, extendedActions: number) {
  const contract = getTonClient(network).open(
    MfaMaster.createFromAddress(Address.parse(MFA_MASTER_ADDRESS)),
  );

  return contract.getEstimatedFee({ forwardMsg, actions, extendedActions });
}
