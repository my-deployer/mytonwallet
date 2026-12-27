import { useMemo } from '../../../lib/teact/teact';

import type { UiAddonSearchItem } from '../../../addons';

import { logDebugError } from '../../../util/logs';
import { getHasSecretPart } from '../../../util/secretPhrase';
import { getUiAddon } from '../../../addons';
import useSearchRequest from './useSearchRequest';

import useLang from '../../../hooks/useLang';
import useLastCallback from '../../../hooks/useLastCallback';

/** A query with a private key or a part of a secret phrase never reaches the addon */
export default function useAddonSearchFound(query: string, isEnabled: boolean) {
  const { code: langCode } = useLang();
  const addonSearch = getUiAddon()?.search;
  const hasSecret = useMemo(() => getHasSecretPart(query), [query]);
  const searchedQuery = isEnabled && addonSearch && !hasSecret ? addonSearch.normalizeQuery(query) : '';

  // The addon's search code loads with its first query, so a failed chunk load is a failed read
  const findItems = useLastCallback(async (): Promise<UiAddonSearchItem[] | undefined> => {
    try {
      return await addonSearch!.find(query, langCode);
    } catch (err) {
      logDebugError('useAddonSearchFound', err);
      return undefined;
    }
  });

  const { result, isPending } = useSearchRequest(searchedQuery, findItems);

  return { foundItems: result, isPending };
}
