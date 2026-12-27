import type { ApiSwapAsset } from '../types';

import { getIsSupportedChain, getTokenInfo } from '../../util/chain';
import { buildTokenAddressKey, buildTokenId } from '../../util/tokenId';
import withCache from '../../util/withCache';

type TokenRow = Pick<ApiSwapAsset, 'tokenId' | 'chain' | 'tokenAddress' | 'decimals'>;

const getConfigDecimals = /* #__PURE__ */ withCache((): ReadonlyMap<string, number> => new Map(
  Object.values(getTokenInfo()).map(({ tokenId, chain, decimals }) => (
    [`${chain}:${buildTokenAddressKey(tokenId.slice(chain.length + 1))}`, decimals]
  )),
));

/**
 * Returns `undefined` for a row whose `chain` or `tokenAddress` names another asset than its `tokenId`. Assets of the
 * chains the wallet lacks are matched by the chain only, as their contracts have no format to compare in.
 * The decimals of the assets in the app config always come from the config.
 */
export function pinTokenIdentity<T extends TokenRow>(token: T): T | undefined {
  const { tokenId, chain, tokenAddress } = token;

  try {
    if (!tokenId.startsWith(`${chain}:`)) return undefined;
    if (!getIsSupportedChain(chain)) return token;

    const idAddress = tokenId.slice(chain.length + 1);
    if (idAddress === 'native') {
      if (tokenAddress && tokenAddress !== 'native') return undefined;
      return pinDecimals(tokenAddress ? { ...token, tokenAddress: undefined } : token, idAddress);
    }

    // Building the ID is slow, and only another spelling of the address needs it
    if (!tokenAddress || (tokenAddress !== idAddress && buildTokenId(chain, tokenAddress) !== tokenId)) {
      return undefined;
    }

    return pinDecimals(token, buildTokenAddressKey(idAddress));
  } catch {
    // A malformed row names no asset, and must not stop the ones after it
    return undefined;
  }
}

function pinDecimals<T extends TokenRow>(token: T, addressKey: string): T {
  const decimals = getConfigDecimals().get(`${token.chain}:${addressKey}`);
  return decimals === undefined || decimals === token.decimals ? token : { ...token, decimals };
}
