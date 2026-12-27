import type { ApiChain } from '../types';

import { getChainConfig, getIsSupportedChain, getTokenInfo } from '../../util/chain';
import { isValidTokenDecimals } from '../../util/decimals';
import { buildTokenId, parseTokenId } from '../../util/tokenId';
import chains from '../chains';

/** The token is not the one the wallet knows by its id. A Futures review answers it with this message */
export class DepositTokenMismatchError extends Error {
  constructor() {
    super('PerpsReviewChanged');
  }
}

/**
 * The contract of the token a swap deposit sends, none for a native coin. The signed amount is counted with the token's
 * decimals, so they have to be those the wallet knows. Only a deposit to sign asks the chain about a token it does not
 */
export async function resolveSwapDepositContract(
  chain: ApiChain, token: { tokenId: string; decimals: number; contract?: string }, isFirm: boolean,
) {
  const { tokenId, decimals } = token;
  const identity = parseTokenId(tokenId);
  if (!identity || !getIsSupportedChain(chain) || identity.chain !== chain
    || (token.contract && buildTokenId(chain, token.contract) !== tokenId)) {
    throw new DepositTokenMismatchError();
  }
  const contract = identity.address;
  // The token cache holds the backend's figures, so the comparison is with the config
  const known = contract ? getTokenInfo()[tokenId] : getChainConfig(chain).nativeToken;
  if (!isValidTokenDecimals(decimals) || (known && known.decimals !== decimals)) {
    throw new DepositTokenMismatchError();
  }
  if (isFirm && !known && contract && await chains[chain].fetchTokenDecimals('mainnet', contract) !== decimals) {
    throw new DepositTokenMismatchError();
  }
  return contract;
}
