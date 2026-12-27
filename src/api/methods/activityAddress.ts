import { getChainByTokenId } from '../../util/tokens';
import chains from '../chains';

/** Whether two spellings name one address of the chain the token is on */
export function isSameTokenAddress(tokenId: string, left: string, right: string) {
  if (left === right) return true;

  try {
    const chainSdk = chains[getChainByTokenId(tokenId)];

    return chainSdk.normalizeAddress(left) === chainSdk.normalizeAddress(right);
  } catch {
    // A token of a chain this build has no SDK for, or a string that is no address of the chain
    return false;
  }
}
