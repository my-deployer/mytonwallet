import type { SolanaParsedEvent } from './types';

import { SOLANA } from '../../../config';
import { fetchJson } from '../../../util/fetch';
import { ApiServerError } from '../../errors';
import { getTokenActivitySlice } from './activities';

jest.mock('../../../util/fetch', () => ({
  ...jest.requireActual('../../../util/fetch'),
  fetchJson: jest.fn(),
}));
jest.mock('../../environment', () => ({
  getEnvironment: () => ({ apiHeaders: {} }),
}));

const fetchJsonMock = jest.mocked(fetchJson);

const ADDRESS = 'A748r1SoLWaLLet1111111111111111111111111111';
const SENDER = 'BkVfRKReLayer1111111111111111111111111111111';
const NEWEST_BLOCK_TIME = 1_790_000_000;

describe('getTokenActivitySlice', () => {
  beforeEach(() => {
    fetchJsonMock.mockReset();
  });

  it('reads a slice over the largest page of the history methods page by page', async () => {
    serveHistory(700);

    const { activities, hasMore } = await getTokenActivitySlice(
      'mainnet', ADDRESS, SOLANA.tokenId, undefined, undefined, 250,
    );

    expect(activities).toHaveLength(250);
    expect(activities[0].id).toContain('signature-0');
    expect(activities[249].id).toContain('signature-249');
    expect(hasMore).toBe(true);
    expect(fetchJsonMock).toHaveBeenCalledTimes(3);
  });

  it('ends the history at the last page', async () => {
    serveHistory(150);

    const { activities, hasMore } = await getTokenActivitySlice(
      'mainnet', ADDRESS, SOLANA.tokenId, undefined, undefined, 200,
    );

    expect(activities).toHaveLength(150);
    expect(hasMore).toBe(false);
  });

  it('ends the history at a full last page', async () => {
    serveHistory(200);

    const { activities, hasMore } = await getTokenActivitySlice(
      'mainnet', ADDRESS, SOLANA.tokenId, undefined, undefined, 400,
    );

    expect(activities).toHaveLength(200);
    expect(hasMore).toBe(false);
  });

  it('reads a slice within the largest page with one request', async () => {
    serveHistory(700);

    const { activities, hasMore } = await getTokenActivitySlice(
      'mainnet', ADDRESS, SOLANA.tokenId, undefined, undefined, 50,
    );

    expect(activities).toHaveLength(50);
    expect(hasMore).toBe(true);
    expect(fetchJsonMock).toHaveBeenCalledTimes(1);
  });
});

/** Answers as the history method does: refuses a page over 100 and names the next page by a token */
function serveHistory(count: number) {
  const history = Array.from({ length: count }, (_, index) => buildEvent(index));

  fetchJsonMock.mockImplementation((_url, _params, init) => {
    const { limit, paginationToken } = JSON.parse(init!.body as string);
    if (limit > 100) return Promise.reject(new ApiServerError('limit must be between 1 and 100', 400));

    const start = paginationToken ? Number(paginationToken) : 0;
    const end = start + limit;

    return Promise.resolve({
      data: history.slice(start, end),
      paginationToken: end < history.length ? String(end) : undefined,
    });
  });
}

function buildEvent(index: number): SolanaParsedEvent {
  return {
    signature: `signature-${index}`,
    parserStatus: 'OK',
    parsed: {
      blockTime: NEWEST_BLOCK_TIME - index,
      fee: 5000,
      feePayer: SENDER,
      transactionStatus: 'OK',
      nativeTransfers: [{ fromUserAccount: SENDER, toUserAccount: ADDRESS, amount: 1000 }],
      tokenTransfers: [],
      summary: null, // eslint-disable-line no-null/no-null
      instructions: [],
    },
  };
}
