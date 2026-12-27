import React from '../../../lib/teact/teact';
import TeactDOM from '../../../lib/teact/teact-dom';

import type { AgentThreadListItemV2 } from '../../../api/agentV2/protocol/types';

import { callApi } from '../../../api';
import { AGENT_THREAD_LIST_PAGE_SIZE } from '../../agentV2/agentThreadListSections';
import useSearchChats from './useSearchChats';

jest.mock('../../../api', () => ({ callApi: jest.fn() }));

// Teact renders state changes on the next frame, and the effects of that render may change the state for one more
const RENDER_DELAY_MS = 50;
const REQUEST_DELAY_MS = 250;

const OLD_CHAT = makeChat('old', '2026-11-01T10:00:00Z');
const NEW_CHAT = makeChat('new', '2026-11-10T10:00:00Z');
const PINNED_CHAT = makeChat('pinned', '2026-10-01T10:00:00Z', true);
const SECRET_PHRASE = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const PRIVATE_KEY = 'a1'.repeat(32);

const callApiMock = jest.mocked(callApi);

let chats: ReturnType<typeof useSearchChats>;

function Harness({ query, isSearchable = true }: { query: string; isSearchable?: boolean }) {
  chats = useSearchChats(query, isSearchable);
  return undefined;
}

describe('useSearchChats', () => {
  let root: HTMLDivElement;
  let cachedThreads: AgentThreadListItemV2[] | undefined;
  let listThreads: jest.Mock;
  let hasConsent: boolean;

  async function render(query: string, isSearchable?: boolean) {
    TeactDOM.render(<Harness query={query} isSearchable={isSearchable} />, root);
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
  }

  beforeEach(() => {
    jest.useFakeTimers();
    root = document.createElement('div');
    document.body.appendChild(root);
    cachedThreads = undefined;
    hasConsent = true;
    listThreads = jest.fn(() => Promise.resolve(undefined));
    callApiMock.mockReset();
    callApiMock.mockImplementation(((name: string, params?: { query?: string; limit?: number }) => {
      switch (name) {
        case 'getAgentV2Consent':
          return Promise.resolve(hasConsent);
        case 'getAgentV2CachedThreads':
          return Promise.resolve(cachedThreads);
        default:
          return listThreads(params);
      }
    }) as typeof callApi);
  });

  afterEach(async () => {
    TeactDOM.render(undefined, root);
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    root.remove();
    jest.useRealTimers();
  });

  it('shows the stored chats at once and the fresh ones after, pinned first, then by the last activity', async () => {
    cachedThreads = [OLD_CHAT, PINNED_CHAT];
    listThreads.mockResolvedValue(succeed([OLD_CHAT, NEW_CHAT, PINNED_CHAT]));

    await render('');
    expect(chats.recentChats).toEqual([PINNED_CHAT, OLD_CHAT]);
    expect(listThreads).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    expect(listThreads).toHaveBeenCalledWith({ limit: AGENT_THREAD_LIST_PAGE_SIZE });
    expect(chats.recentChats).toEqual([PINNED_CHAT, NEW_CHAT, OLD_CHAT]);
  });

  it('keeps the stored chats when the fresh ones take over 5 seconds', async () => {
    let answer: (result: ReturnType<typeof succeed>) => void = () => undefined;
    cachedThreads = [OLD_CHAT];
    listThreads.mockImplementation(() => new Promise((resolve) => {
      answer = resolve;
    }));

    await render('');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS + 5000);
    expect(listThreads).toHaveBeenCalledTimes(1);

    answer(succeed([OLD_CHAT, NEW_CHAT]));
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(chats.recentChats).toEqual([OLD_CHAT]);
  });

  it('searches once the query stays for 250 ms and keeps the server order', async () => {
    listThreads.mockResolvedValue(succeed([OLD_CHAT, NEW_CHAT]));
    await render('');
    listThreads.mockClear();

    await render('p');
    await render('po');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS - 2 * RENDER_DELAY_MS);
    expect(listThreads).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(2 * RENDER_DELAY_MS);
    expect(listThreads.mock.calls).toEqual([[{ query: 'po' }]]);
    expect(chats.foundChats).toEqual([OLD_CHAT, NEW_CHAT]);
  });

  it('makes no request without the consent to the Agent or for a query whose results have no chats', async () => {
    hasConsent = false;
    await render('port');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    expect(chats.areFoundChatsPending).toBe(false);

    TeactDOM.render(undefined, root);
    hasConsent = true;
    await render('port', false);
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    expect(chats.areFoundChatsPending).toBe(false);
    expect(listThreads).not.toHaveBeenCalled();
  });

  it('gives up a request 5 seconds after its start and ignores its late answer', async () => {
    let answer: (result: ReturnType<typeof succeed>) => void = () => undefined;
    listThreads.mockImplementation(() => new Promise((resolve) => {
      answer = resolve;
    }));

    await render('port');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS + 5000 - RENDER_DELAY_MS);
    expect(chats.areFoundChatsPending).toBe(true);

    await jest.advanceTimersByTimeAsync(2 * RENDER_DELAY_MS);
    expect(chats.areFoundChatsPending).toBe(false);

    answer(succeed([OLD_CHAT]));
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(chats.foundChats).toBeUndefined();
  });

  it('drops the answer to a query that has changed since', async () => {
    let answerFirst: (result: ReturnType<typeof succeed>) => void = () => undefined;
    listThreads.mockImplementation(({ query }: { query?: string }) => (query === 'port'
      ? new Promise((resolve) => {
        answerFirst = resolve;
      })
      : Promise.resolve(succeed([NEW_CHAT]))));

    await render('port');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    await render('portfolio');

    answerFirst(succeed([OLD_CHAT]));
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(chats.foundChats).toBeUndefined();

    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    expect(chats.foundChats).toEqual([NEW_CHAT]);

    await render('port');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    await render('portfolio');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    answerFirst(succeed([OLD_CHAT]));
    await jest.advanceTimersByTimeAsync(RENDER_DELAY_MS);
    expect(chats).toMatchObject({ foundChats: [NEW_CHAT], areFoundChatsPending: false });
  });

  it('shows no chats of an earlier query while the search of the new one waits or fails', async () => {
    await render('');
    listThreads.mockResolvedValueOnce(succeed([NEW_CHAT])).mockResolvedValueOnce({ ok: false });

    await render('port');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    expect(chats.foundChats).toEqual([NEW_CHAT]);

    await render('portfolio');
    expect(chats.foundChats).toBeUndefined();

    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    expect(listThreads).toHaveBeenCalledTimes(2);
    expect(chats.foundChats).toBeUndefined();
  });

  it('waits for a new response when retrying an earlier query', async () => {
    await render('');
    listThreads.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce(succeed([NEW_CHAT]));

    await render('port');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    expect(chats.areFoundChatsPending).toBe(false);

    await render('portfolio');
    await render('port');
    expect(chats.areFoundChatsPending).toBe(true);
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    expect(chats.areFoundChatsPending).toBe(false);
    expect(chats.foundChats).toEqual([NEW_CHAT]);
  });

  it('never sends a query with a secret phrase or a private key', async () => {
    listThreads.mockResolvedValue(succeed([NEW_CHAT]));

    await render('port');
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    listThreads.mockClear();

    await render(SECRET_PHRASE);
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);

    expect(listThreads).not.toHaveBeenCalled();
    expect(chats.foundChats).toBeUndefined();

    // A phrase typed word by word, or a pasted one with its last word removed
    await render(SECRET_PHRASE.split(' ').slice(0, 6).join(' '));
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    await render(SECRET_PHRASE.split(' ').slice(0, 11).join(' '));
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    await render(`https://example.com/?q=${SECRET_PHRASE.replaceAll(' ', '%2C')}`);
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    await render(`https://example.com/?q=${SECRET_PHRASE.replaceAll(' ', '%0A')}`);
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    await render(PRIVATE_KEY);
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);
    await render(`0x${PRIVATE_KEY}`);
    await jest.advanceTimersByTimeAsync(REQUEST_DELAY_MS);

    expect(listThreads).not.toHaveBeenCalled();
  });
});

function succeed(threads: AgentThreadListItemV2[]) {
  return { ok: true, value: { protocolVersion: 4, threads } };
}

function makeChat(id: string, lastActivityAt: string, isPinned?: true) {
  return { thread: { id, lastActivityAt, isPinned } } as AgentThreadListItemV2;
}
