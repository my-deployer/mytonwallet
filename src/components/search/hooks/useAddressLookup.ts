import { useEffect, useMemo, useRef, useState } from '../../../lib/teact/teact';
import { getActions, getGlobal } from '../../../global';

import type { ApiChain, ApiNetwork } from '../../../api/types';
import type { Account } from '../../../global/types';
import type { AddressInfoByChain, AddressQuery } from '../helpers/addressLookup';
import type { SearchLookupTarget } from '../types';
import { ApiCommonError, ApiTokenImportError, ApiTransactionDraftError } from '../../../api/types';

import { isErrorTransferResult } from '../../../global/helpers/transfer';
import { selectCurrentAccountId } from '../../../global/selectors';
import { getChainConfig } from '../../../util/chain';
import { withTimeout } from '../../../util/schedulers';
import { callApi } from '../../../api';
import { getContractTokenId } from '../helpers/resultIdentity';
import { SEARCH_REQUEST_TIMEOUT_MS } from './useSearchRequest';

import useLastCallback from '../../../hooks/useLastCallback';

type CheckStatus = 'pending' | 'done' | 'failed';

interface Lookup {
  request: AddressQuery;
  checks: Record<SearchLookupTarget, Partial<Record<ApiChain, CheckStatus>>>;
  infoByChain: AddressInfoByChain;
}

const LOOKUP_DELAY_MS = 200;
const LOOKUP_TARGETS: SearchLookupTarget[] = ['wallet', 'token'];
const NO_INFO: AddressInfoByChain = {};
const NOTHING_FOUND_ERRORS = new Set<string>([
  ApiTokenImportError.AddressDoesNotExist, ApiTokenImportError.NotATokenAddress, ApiCommonError.InvalidAddress,
  ApiTransactionDraftError.InvalidAddressFormat,
]);

/**
 * Looks up a typed address or domain as a wallet, and as a token contract where the account can have tokens. Each new
 * `request` object drops the answers to the previous one.
 */
export default function useAddressLookup(
  network: ApiNetwork, request?: AddressQuery, accountChains: Account['byChain'] = {},
) {
  const requestRef = useRef<AddressQuery>();
  const [lookup, setLookup] = useState<Lookup>();

  function update(target: AddressQuery, change: (current: Lookup) => Lookup) {
    if (requestRef.current !== target) return;

    setLookup((current) => (current?.request === target ? change(current) : current));
  }

  const checkWallet = useLastCallback(async (target: AddressQuery, chain: ApiChain) => {
    const info = await withTimeout(
      callApi('getAddressInfo', chain, network, target.textByChain[chain]!), SEARCH_REQUEST_TIMEOUT_MS, undefined,
    );
    // An error can come with an address, which it does not confirm
    const resolvedInfo = isErrorTransferResult(info) ? undefined : info;
    const resolvedAddress = resolvedInfo?.resolvedAddress;
    // The token of a typed address is checked from the start
    const tokenAddress = target.domain && resolvedAddress;
    const isTokenNext = Boolean(tokenAddress) && getIsTokenCheckNeeded(chain, tokenAddress, accountChains);

    update(target, ({ checks, infoByChain, ...rest }) => ({
      ...rest,
      checks: {
        wallet: { ...checks.wallet, [chain]: resolvedAddress ? 'done' : getErrorCheckStatus(info) },
        token: isTokenNext ? { ...checks.token, [chain]: 'pending' } : checks.token,
      },
      infoByChain: resolvedAddress ? { ...infoByChain, [chain]: resolvedInfo } : infoByChain,
    }));

    if (isTokenNext && requestRef.current === target) void checkToken(target, chain, tokenAddress);
  });

  const checkToken = useLastCallback(async (target: AddressQuery, chain: ApiChain, address: string) => {
    const accountId = selectCurrentAccountId(getGlobal())!;
    const token = await withTimeout(
      callApi('fetchToken', accountId, chain, address), SEARCH_REQUEST_TIMEOUT_MS, undefined,
    );
    if (requestRef.current !== target) return;

    if (!isErrorTransferResult(token)) getActions().addFetchedToken({ token });

    update(target, ({ checks, ...rest }) => ({
      ...rest,
      checks: {
        ...checks,
        token: { ...checks.token, [chain]: isErrorTransferResult(token) ? getErrorCheckStatus(token) : 'done' },
      },
    }));
  });

  const start = useLastCallback((target: AddressQuery) => {
    const { domain, textByChain } = target;
    const chains = Object.keys(textByChain) as ApiChain[];
    const tokenChains = domain ? [] : chains.filter((chain) => (
      getIsTokenCheckNeeded(chain, textByChain[chain]!, accountChains)
    ));

    setLookup({
      request: target,
      checks: { wallet: buildPendingChecks(chains), token: buildPendingChecks(tokenChains) },
      infoByChain: NO_INFO,
    });

    chains.forEach((chain) => void checkWallet(target, chain));
    tokenChains.forEach((chain) => void checkToken(target, chain, textByChain[chain]!));
  });

  useEffect(() => {
    requestRef.current = request;
    if (!request) return undefined;

    const timeout = window.setTimeout(() => start(request), LOOKUP_DELAY_MS);

    return () => {
      requestRef.current = undefined;
      window.clearTimeout(timeout);
    };
  }, [request, start]);

  const currentLookup = request && lookup?.request === request ? lookup : undefined;

  const retry = useLastCallback((target: SearchLookupTarget) => {
    if (!currentLookup) return;

    const { request: failedRequest, infoByChain } = currentLookup;
    const chains = getChainsWithStatus(currentLookup, target, 'failed');
    update(failedRequest, ({ checks, ...rest }) => ({
      ...rest, checks: { ...checks, [target]: { ...checks[target], ...buildPendingChecks(chains) } },
    }));

    for (const chain of chains) {
      if (target === 'wallet') {
        void checkWallet(failedRequest, chain);
      } else {
        const address = infoByChain[chain]?.resolvedAddress ?? failedRequest.textByChain[chain]!;
        void checkToken(failedRequest, chain, address);
      }
    }
  });

  const requests = useMemo(() => {
    if (!request) return undefined;

    const isTokenPending = Boolean(currentLookup && getChainsWithStatus(currentLookup, 'token', 'pending').length);

    return {
      isPending: !currentLookup || isTokenPending || getChainsWithStatus(currentLookup, 'wallet', 'pending').length > 0,
      isTokenPending,
      failedTargets: currentLookup
        ? LOOKUP_TARGETS.filter((target) => getChainsWithStatus(currentLookup, target, 'failed').length)
        : [],
    };
  }, [request, currentLookup]);

  return { requests, infoByChain: currentLookup?.infoByChain ?? NO_INFO, retry };
}

function getChainsWithStatus({ checks }: Lookup, target: SearchLookupTarget, status: CheckStatus) {
  return (Object.keys(checks[target]) as ApiChain[]).filter((chain) => checks[target][chain] === status);
}

function buildPendingChecks(chains: ApiChain[]): Partial<Record<ApiChain, CheckStatus>> {
  return Object.fromEntries(chains.map((chain) => [chain, 'pending']));
}

// The search finds the tokens of the catalog and of the swap list without a request
function getIsTokenCheckNeeded(chain: ApiChain, address: string, accountChains: Account['byChain']) {
  if (!(chain in accountChains) || !getChainConfig(chain).canImportTokens) return false;

  const tokenId = getContractTokenId(chain, address);
  const { tokenInfo, swapTokenInfo } = getGlobal();

  return tokenId !== undefined && !tokenInfo.byTokenId[tokenId] && !swapTokenInfo.byTokenId[tokenId];
}

function getErrorCheckStatus(answer?: object): CheckStatus {
  return answer && 'error' in answer && NOTHING_FOUND_ERRORS.has(answer.error as string) ? 'done' : 'failed';
}
