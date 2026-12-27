import type { ApiChain } from '../api/types';

import { DEFAULT_CHAIN } from '../config';
import { getDisplayOrderedChains, getOrderedAccountChains } from './chain';
import { orderByPattern } from './iteratees';
import { moveTab } from './tabReorder';

export function getFundAccountChains(byChain: Partial<Record<ApiChain, unknown>>, savedOrder?: ApiChain[]) {
  return orderFundChains(getOrderedAccountChains(byChain), savedOrder);
}

export function getFundChain(chains: ApiChain[], savedOrder?: ApiChain[], selectedChain?: ApiChain) {
  if (selectedChain && chains.includes(selectedChain)) return selectedChain;
  if (!savedOrder && chains.includes(DEFAULT_CHAIN)) return DEFAULT_CHAIN;

  return chains[0] ?? DEFAULT_CHAIN;
}

export function moveFundChain(chain: ApiChain, targetChain: ApiChain, savedOrder?: ApiChain[]) {
  const order = orderFundChains(getDisplayOrderedChains(), savedOrder);

  return moveTab(order, order.indexOf(chain), order.indexOf(targetChain));
}

function orderFundChains(chains: ApiChain[], savedOrder: ApiChain[] = []) {
  return orderByPattern(chains, (chain) => chain, savedOrder);
}
