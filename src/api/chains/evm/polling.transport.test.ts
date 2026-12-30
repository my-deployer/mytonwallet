import type { BackendTransportPushEventMap } from '../../transport/types';
import type { ApiAccountWithChain, EVMChain } from '../../types';

import { setIsBackendTransportEnabled } from '../../transport/config';
import { setupActivePolling } from './polling';

const mockListenersByEvent = new Map<string, Set<(update: any) => void>>();

/** Stands for the connection to the backend: the tests push the events the backend sends through it */
const mockSocket = {
  ensureConnected: jest.fn().mockResolvedValue(undefined),
  onPush: jest.fn((event: string, listener: (update: any) => void) => {
    if (!mockListenersByEvent.has(event)) mockListenersByEvent.set(event, new Set());
    mockListenersByEvent.get(event)!.add(listener);
    return () => {
      mockListenersByEvent.get(event)!.delete(listener);
    };
  }),
  onConnect: jest.fn(() => () => {}),
  onDisconnect: jest.fn(() => () => {}),
};

jest.mock('../../transport/socket', () => ({
  BackendTransportSocket: jest.fn(() => mockSocket),
}));

const ACCOUNT_ID = '0-mainnet';
const ADDRESS = '0x5819e5Ff34198F315322e1863Be6C3dC927cC5C3';
const OTHER_ADDRESS = '0x2211d1D0020DAEA8039E46Cf1367962070d77DA9';

const onUpdate = jest.fn();
let stops: NoneToVoidFunction[] = [];

function start(addressByChain: Partial<Record<EVMChain, string>>, accountId = ACCOUNT_ID) {
  const byChain = Object.fromEntries(Object.entries(addressByChain).map(([chain, address]) => [chain, { address }]));
  const account = { type: 'view', byChain } as unknown as ApiAccountWithChain<EVMChain>;

  for (const chain of Object.keys(addressByChain) as EVMChain[]) {
    stops.push(setupActivePolling(chain, accountId, account, onUpdate, jest.fn(), {}));
  }
}

function pushDomains(domainByChain: BackendTransportPushEventMap['ethereum:account']['domainByChain']) {
  for (const listener of mockListenersByEvent.get('ethereum:account') ?? []) {
    listener({ accountId: ACCOUNT_ID, domainByChain });
  }
}

function getShownDomains() {
  return onUpdate.mock.calls.map(([update]) => {
    expect(update).toMatchObject({ type: 'updateAccount', accountId: ACCOUNT_ID });
    return [update.chain, update.domain];
  });
}

describe('the ENS domain the backend sends for the wallet', () => {
  beforeEach(() => {
    onUpdate.mockClear();
    setIsBackendTransportEnabled(true);
  });

  afterEach(() => {
    for (const stop of stops) stop();
    stops = [];
    setIsBackendTransportEnabled(false);
  });

  it('is shown in the chains it is sent for, and removed from the others', () => {
    start({ ethereum: ADDRESS, base: ADDRESS, polygon: ADDRESS });
    expect(onUpdate).not.toHaveBeenCalled();

    pushDomains({ ethereum: 'vitalik.eth', base: 'vitalik.eth', arbitrum: 'vitalik.eth' });

    expect(getShownDomains()).toEqual(expect.arrayContaining([
      ['ethereum', 'vitalik.eth'], ['base', 'vitalik.eth'], ['polygon', false],
    ]));
    // The account has no wallet in Arbitrum
    expect(onUpdate).toHaveBeenCalledTimes(3);
  });

  it('is removed once the wallet has none', () => {
    start({ ethereum: ADDRESS, base: ADDRESS });
    pushDomains({});

    expect(getShownDomains()).toEqual(expect.arrayContaining([['ethereum', false], ['base', false]]));
  });

  it('is shown beside the same address in another letter case, which a view link can have', () => {
    start({ ethereum: ADDRESS, base: ADDRESS.toLowerCase() });
    pushDomains({ ethereum: 'vitalik.eth', base: 'vitalik.eth' });

    expect(getShownDomains()).toEqual(expect.arrayContaining([['ethereum', 'vitalik.eth'], ['base', 'vitalik.eth']]));
  });

  it('is not shown beside another address the account has in some chain', () => {
    start({ ethereum: ADDRESS, hyperliquid: OTHER_ADDRESS });
    pushDomains({ ethereum: 'vitalik.eth', hyperliquid: 'vitalik.eth' });

    expect(getShownDomains()).toEqual([['ethereum', 'vitalik.eth']]);
  });

  it.each([
    ['has a letter of another alphabet', 'faceb\u043Eok.eth'],
    ['is not in the normal form', 'Vitalik.eth'],
    ['is a DNS name, which the Send form does not accept', 'example.xyz'],
  ])('is not shown when it %s', (_, domain) => {
    start({ ethereum: ADDRESS });
    pushDomains({ ethereum: domain });

    expect(getShownDomains()).toEqual([['ethereum', false]]);
  });

  it('is no longer listened to after the account stops being the active one', () => {
    start({ ethereum: ADDRESS });
    for (const stop of stops) stop();
    pushDomains({ ethereum: 'vitalik.eth' });

    expect(onUpdate).not.toHaveBeenCalled();
  });
});
