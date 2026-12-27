import type { ApiChain } from '../types';

import { NEAR_INTENTS_STATUS_URL } from '../../config';
import { getChainConfig } from '../../util/chain';
import { fromDecimal } from '../../util/decimals';
import { fetchJson } from '../../util/fetch';
import { chains } from '../chains';
import { ApiServerError } from '../errors';

/** 1Click asset that credits the Hyperliquid perps balance, not HyperEVM and not spot. */
const HYPERLIQUID_PERPS_USDC_ASSET = '1cs_v1:hypercore:hip1:0x6d1e7cde53ba9467b783cb7c530ce054';
const HYPERLIQUID_PERPS_USDC_DECIMALS = 8;
const NEAR_INTENTS_TOKENS_URL = new URL('tokens', NEAR_INTENTS_STATUS_URL).href;
const STATUS_TIMEOUT_MS = 10_000;

type OneClickToken = { assetId?: unknown; blockchain?: unknown; contractAddress?: unknown };

type OneClickStatus = {
  status?: unknown;
  quoteResponse?: {
    quoteRequest?: Record<string, unknown>;
    quote?: Record<string, unknown>;
  };
};

/**
 * Refuses a deposit address unless 1Click itself says its unpaid quote credits `recipient` and refunds `refundTo`.
 * 1Click pays the recipient of the quote whatever wallet funds the address, so the address decides where funds go.
 * Returns the quote's deadline, past which 1Click no longer honours the address.
 */
export async function assertNearIntentsDepositIntegrity(
  deposit: { depositAddress: string; depositMemo?: string },
  expected: {
    recipient: string;
    minCredit: string;
    origin: { chain: ApiChain; contract?: string; refundTo: string; amountIn: bigint };
  },
): Promise<number> {
  const memo = deposit.depositMemo || undefined;
  let answer: OneClickStatus;
  let tokens: OneClickToken[];
  try {
    [answer, tokens] = await Promise.all([
      fetchJson<OneClickStatus>(
        NEAR_INTENTS_STATUS_URL,
        { depositAddress: deposit.depositAddress, depositMemo: memo },
        undefined,
        { timeouts: STATUS_TIMEOUT_MS },
      ),
      fetchJson<OneClickToken[]>(NEAR_INTENTS_TOKENS_URL, undefined, undefined, { timeouts: STATUS_TIMEOUT_MS }),
    ]);
  } catch (err) {
    // 1Click answers 404 for an address none of its quotes issued
    if (err instanceof ApiServerError && err.statusCode === 404) throw new Error('PerpsReviewChanged');
    throw err;
  }

  const request = answer?.quoteResponse?.quoteRequest;
  const quote = answer?.quoteResponse?.quote;
  const { chain, contract, refundTo, amountIn } = expected.origin;
  const originToken = Array.isArray(tokens)
    ? tokens.find((token) => token?.assetId === request?.originAsset)
    : undefined;

  try {
    const deadline = Date.parse(String(quote?.deadline));
    if (
      answer.status === 'PENDING_DEPOSIT'
      && request && quote
      && request.dry === false
      && quote.depositAddress === deposit.depositAddress
      && (quote.depositMemo || undefined) === memo
      && request.destinationAsset === HYPERLIQUID_PERPS_USDC_ASSET
      && request.recipientType === 'DESTINATION_CHAIN'
      && isSameAddress('arbitrum', request.recipient, expected.recipient)
      && request.depositType === 'ORIGIN_CHAIN'
      && request.refundType === 'ORIGIN_CHAIN'
      && isSameAddress(chain, request.refundTo, refundTo)
      && BigInt(String(quote.amountIn)) === amountIn
      && BigInt(String(quote.minAmountOut)) >= fromDecimal(expected.minCredit, HYPERLIQUID_PERPS_USDC_DECIMALS)
      && isSameOriginAsset(chain, contract, originToken)
      && deadline > Date.now()
    ) {
      return deadline;
    }
  } catch {
    // A field that does not parse is a quote that does not match
  }

  throw new Error('PerpsReviewChanged');
}

/** The same amount of a token on another chain or of another token would reach an address 1Click does not watch */
function isSameOriginAsset(chain: ApiChain, contract: string | undefined, token: OneClickToken | undefined) {
  const blockchain = getChainConfig(chain).nearIntentsBlockchain;
  if (!blockchain || token?.blockchain !== blockchain) return false;
  // 1Click lists a chain's own coin with an empty contract
  if (!contract) return !token.contractAddress;

  return isSameAddress(chain, token.contractAddress, contract);
}

function isSameAddress(chain: ApiChain, actual: unknown, expected: string) {
  if (typeof actual !== 'string' || !actual) return false;
  const { normalizeAddress } = chains[chain];

  return normalizeAddress(actual) === normalizeAddress(expected);
}
