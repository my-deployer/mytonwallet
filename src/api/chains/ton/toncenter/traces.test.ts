import { callToncenterV3 } from './other';
import { fetchTraceByIdOrHash } from './traces';

jest.mock('./other', () => ({ callToncenterV3: jest.fn() }));

const TRACE_ID = 'EUK3g7wOzZ65DT8RCGB4ANqkRFrCJXwVIDsGYbFufRY=';
const RECIPIENT_TX_HASH = 'CBlyhsUuxVovzn6QuZ8Lxm/+qoUgt1TZYkiWlOrVXXE=';
const MESSAGE_HASH = 'e7ngwYzsnmD7OCyLQAin0bvjsJrDtVYVF5dO4NIozlw=';
const TRACE = { trace_id: TRACE_ID };

// What Toncenter finds the trace by: the trace id is the hash of the root transaction
const TRACE_HASHES: Record<string, string[]> = {
  trace_id: [TRACE_ID],
  tx_hash: [TRACE_ID, RECIPIENT_TX_HASH],
  msg_hash: [MESSAGE_HASH],
};

describe('fetchTraceByIdOrHash', () => {
  beforeEach(() => {
    jest.mocked(callToncenterV3).mockImplementation((network, path, data) => {
      const isFound = Object.entries(TRACE_HASHES).some(([param, hashes]) => hashes.includes(data?.[param]));
      return Promise.resolve({ traces: isFound ? [TRACE] : [], address_book: {}, metadata: {} });
    });
  });

  it.each([
    ['the trace id', TRACE_ID],
    ['the hash of a transaction that is not the root one', RECIPIENT_TX_HASH],
    ['a message hash', MESSAGE_HASH],
  ])('finds the trace by %s', async (_, txId) => {
    const { trace } = await fetchTraceByIdOrHash({ network: 'mainnet', txId });

    expect(trace).toBe(TRACE);
  });

  it('returns no trace for an unknown hash', async () => {
    const { trace } = await fetchTraceByIdOrHash({ network: 'mainnet', txId: 'unknown' });

    expect(trace).toBeUndefined();
  });
});
