import { useEffect, useMemo, useState } from '../../../lib/teact/teact';

import type { AgentThreadListItemV2 } from '../../../api/agentV2/protocol/types';

import { withTimeout } from '../../../util/schedulers';
import { getHasSecretPart } from '../../../util/secretPhrase';
import { callApi } from '../../../api';
import subscribeToAgentV2Consent from '../../agent/helpers/subscribeToAgentV2Consent';
import { AGENT_THREAD_LIST_PAGE_SIZE, compareAgentThreadListItems } from '../../agentV2/agentThreadListSections';
import useSearchRequest, { SEARCH_REQUEST_TIMEOUT_MS } from './useSearchRequest';

const RECENT_CHATS_REQUEST_DELAY_MS = 250;

/**
 * The recent chats for an empty query, and the ones that the Agent finds for a typed one. The request goes out without a
 * confirmation, so it needs the consent to the Agent and a query without a secret.
 */
export default function useSearchChats(query: string, isSearchable: boolean) {
  const [hasConsent, setHasConsent] = useState(false);
  const [recentChats, setRecentChats] = useState<AgentThreadListItemV2[]>();
  const trimmedQuery = query.trim();
  const isEmpty = !trimmedQuery;
  const hasSecret = useMemo(() => getHasSecretPart(trimmedQuery), [trimmedQuery]);

  useEffect(() => subscribeToAgentV2Consent(setHasConsent), []);

  useEffect(() => {
    if (!isEmpty) return undefined;

    let isCurrent = true;

    void callApi('getAgentV2CachedThreads').then((threads) => {
      // A fresh list that came first is newer than the stored one
      if (isCurrent && threads) setRecentChats((current) => current ?? sortChats(threads));
    });

    const timeout = window.setTimeout(async () => {
      const result = await withTimeout(
        callApi('listAgentV2Threads', { limit: AGENT_THREAD_LIST_PAGE_SIZE }), SEARCH_REQUEST_TIMEOUT_MS, undefined,
      );
      if (isCurrent && result?.ok) setRecentChats(sortChats(result.value.threads));
    }, RECENT_CHATS_REQUEST_DELAY_MS);

    return () => {
      isCurrent = false;
      window.clearTimeout(timeout);
    };
  }, [isEmpty]);

  const { result: foundChats, isPending } = useSearchRequest(
    isSearchable && hasConsent && !hasSecret ? trimmedQuery : '', findChats,
  );

  return { recentChats, foundChats, areFoundChatsPending: isPending };
}

async function findChats(query: string) {
  const result = await callApi('listAgentV2Threads', { query });

  return result?.ok ? result.value.threads : undefined;
}

function sortChats(items: AgentThreadListItemV2[]) {
  return [...items].sort(compareAgentThreadListItems);
}
