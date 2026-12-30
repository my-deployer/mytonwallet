import type { ElementRef } from '../../lib/teact/teact';
import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from '../../lib/teact/teact';
import { getActions, getGlobal, withGlobal } from '../../global';

import type { ApiBaseCurrency, ApiCurrencyRates, ApiStakingState } from '../../api/types';
import type {
  Account, AccountSettings, GlobalState, PerpsCurrency, PerpsState, SearchEmptySection, SearchEmptySectionMode,
} from '../../global/types';
import type { SearchData } from './hooks/useSearchSections';
import type { SearchAutocomplete, SearchResult, SearchSection } from './types';

import { requestForcedReflow } from '../../lib/fasterdom/fasterdom';
import { getIsAgentV2SupportEntryVisible } from '../../global/agentV2/uiCapabilities';
import {
  selectAccountPerpsEquity,
  selectCanReadPerps,
  selectCurrentAccount,
  selectCurrentAccountId,
  selectCurrentAccountPerps,
  selectCurrentAccountSettings,
  selectCurrentAccountState,
  selectCurrentNetwork,
  selectDefaultOnRampChain,
  selectHasPassword,
  selectIsAgentSupportEntryPointEnabled,
  selectIsCurrentAccountReadOnly,
  selectIsMultichainAccount,
  selectIsStakingDisabled,
  selectIsSwapDisabled,
  selectNetworkAccounts,
  selectOpenSection,
  selectOrderedAccounts,
  selectPerpsCurrency,
  selectSwapTokens,
  selectTokenInfoUserTokens,
} from '../../global/selectors';
import { areDeepEqual } from '../../util/areDeepEqual';
import buildClassName from '../../util/buildClassName';
import { getClipBorderRadius } from '../../util/clipCornerRadius';
import { getIsInputMethodKey } from '../../util/domEvents';
import getTestId from '../../util/getTestId';
import { animateHeightReveal, animateShift } from '../../util/layoutChangeAnimation';
import { getHasSentSecret } from '../../util/secretPhrase';
import { getUiAddon, selectIsAddonEnabled } from '../../addons';
import { callApi } from '../../api';
import { useAgentSupportHandoff } from '../agentV2/useAgentSuggestions';
import { buildSearchAutocomplete } from './helpers/autocomplete';
import { openSearchResult } from './helpers/openSearchResult';
import { getResultKey } from './helpers/resultIdentity';

import { useDeviceScreen } from '../../hooks/useDeviceScreen';
import useFlag from '../../hooks/useFlag';
import useKeyboardListNavigation from '../../hooks/useKeyboardListNavigation';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import useLayoutEffectWithPrevDeps from '../../hooks/useLayoutEffectWithPrevDeps';
import { useMultipleAccountsBalances } from '../../hooks/useMultipleAccountsBalances';
import useSyncEffect from '../../hooks/useSyncEffect';
import useSyncEffectWithPrevDeps from '../../hooks/useSyncEffectWithPrevDeps';
import useTimeout from '../../hooks/useTimeout';
import useSearchSections from './hooks/useSearchSections';

import AgentSupportRequestModal from '../agent/AgentSupportRequestModal';
import Button from '../ui/Button';
import { FROM_SLIDE_CLASS_NAME, INACTIVE_SLIDE_CLASS_NAME } from '../ui/Transition';
import SearchModeSwitch from './SearchModeSwitch';
import { SEARCH_TRANSITION_DURATION_MS } from './SearchPanelAsync';
import SearchResultSection from './SearchResultSection';

import modeSwitchStyles from './SearchModeSwitch.module.scss';
import styles from './SearchPanel.module.scss';

interface OwnProps {
  query: string;
  /** The search field, which keeps the focus while the arrows and `Enter` choose a result */
  inputRef: ElementRef<HTMLInputElement>;
  /** The id of the list of results, which the search field controls. The rows take ids that start with it. */
  resultsId: string;
  onLoadingChange: (isLoading: boolean) => void;
  onAutocompleteChange: (autocomplete?: SearchAutocomplete) => void;
  onSelectedResultIdChange: (id?: string) => void;
}

interface StateProps extends SearchData {
  isSupportConfigured: boolean;
  currentAccountId?: string;
  baseCurrency: ApiBaseCurrency;
  perpsCurrency: PerpsCurrency;
  perpsLiveContextById?: PerpsState['liveContextById'];
  isSensitiveDataHidden?: boolean;
  areTokenNamesLocalized?: boolean;
  areChainBadgesShown?: boolean;
  networkAccounts?: Record<string, Account>;
  byAccountId: GlobalState['byAccountId'];
  tokenInfo: GlobalState['tokenInfo'];
  settingsByAccountId: Record<string, AccountSettings>;
  areTokensWithNoCostHidden?: boolean;
  currencyRates: ApiCurrencyRates;
  stakingDefault: ApiStakingState;
  currentAccountPerpsEquity?: string;
}

// The rows are the options of the list. A section that switches its list cross-fades it, and the outgoing list stays
// in the DOM until the fade ends and the transition removes it. Only the rows of the shown lists count, so they go
// in the order of the results.
const RESULT_SELECTOR = `[role="option"]:not(.${FROM_SLIDE_CLASS_NAME} *):not(.${INACTIVE_SLIDE_CLASS_NAME} *)`;
const SECTION_SHIFT_DURATION_MS = 250;

// Contact Support follows the config's Settings entry point
function getIsSupportEntryVisible(global: GlobalState) {
  return getIsAgentV2SupportEntryVisible() && selectIsAgentSupportEntryPointEnabled(global, 'settings');
}

function SearchPanel({
  query,
  inputRef,
  resultsId,
  baseCurrency,
  perpsCurrency,
  perpsLiveContextById,
  isSupportConfigured,
  currentAccountId,
  isSensitiveDataHidden,
  areTokenNamesLocalized,
  areChainBadgesShown,
  networkAccounts,
  byAccountId,
  tokenInfo,
  settingsByAccountId,
  areTokensWithNoCostHidden,
  currencyRates,
  stakingDefault,
  currentAccountPerpsEquity,
  onLoadingChange,
  onAutocompleteChange,
  onSelectedResultIdChange,
  ...searchData
}: OwnProps & StateProps) {
  const {
    closeSearch, suspendSearch, setSearchEmptySectionMode, clearSearchHistory, openAgent, switchToAgent, showError,
  } = getActions();

  const lang = useLang();
  const { isPortrait } = useDeviceScreen();
  const scrollRef = useRef<HTMLDivElement>();

  const supportHandoff = useAgentSupportHandoff(isSupportConfigured && !query.trim());
  const hasSupport = supportHandoff?.status === 'available' && supportHandoff.requestState !== 'failed';
  const [hasSupportWalletAddresses, setHasSupportWalletAddresses] = useState<boolean>();
  const supportCheckRef = useRef<object>();
  useEffect(() => {
    setHasSupportWalletAddresses(undefined);
    return () => {
      supportCheckRef.current = undefined;
    };
  }, [hasSupport, currentAccountId]);

  const handleSupportClick = useLastCallback(async () => {
    if (!hasSupport || supportCheckRef.current) return;
    const check = {};
    supportCheckRef.current = check;
    const [status, hasConsent] = await Promise.all([
      callApi('getAgentV2SupportHandoffStatus'),
      callApi('getAgentV2Consent'),
    ]);
    if (supportCheckRef.current !== check) return;
    supportCheckRef.current = undefined;
    const global = getGlobal();
    if (!getIsSupportEntryVisible(global) || currentAccountId !== selectCurrentAccountId(global)) return;
    if (status !== 'available' || hasConsent === undefined) {
      showError({ error: 'An error occurred' });
      return;
    }
    setHasSupportWalletAddresses(Boolean(currentAccountId) && hasConsent);
  });
  const closeSupportRequest = useLastCallback(() => setHasSupportWalletAddresses(undefined));
  const confirmSupportRequest = useLastCallback(() => {
    const global = getGlobal();
    if (!getIsSupportEntryVisible(global) || currentAccountId !== selectCurrentAccountId(global)) return;
    switchToAgent();
    openAgent({ isSupportRequest: true });
    closeSearch();
  });

  const {
    sections, searchedQuery, rankingSnapshot, lookup, areFoundChatsPending, retryLookup,
  } = useSearchSections(lang, query, { ...searchData, hasSupport });
  const isLoading = Boolean(lookup?.isPending);
  const results = useMemo(() => sections.flatMap((section) => section.results), [sections]);
  // A query with a secret gets neither `Ask Agent` nor `Search in Google`, so a note in their place tells why
  const isSecretKept = useMemo(() => getHasSentSecret(searchedQuery.trim()), [searchedQuery]);
  // A row is known by its section and its result. A row that only acts on the query - a link, `Ask Agent`,
  // `Search in Google` - is the only one of its kind in its section.
  const resultKeys = useMemo(() => sections.flatMap(({ key, results: sectionResults }) => sectionResults.map(
    (result) => `${key}:${getResultKey(result) ?? result.kind}`,
  )), [sections]);
  const bestMatch = sections[0]?.key === 'bestMatch' ? sections[0].results[0] : undefined;
  const autocomplete = useMemo(
    () => bestMatch && buildSearchAutocomplete(lang, bestMatch, searchedQuery, areTokenNamesLocalized),
    [lang, bestMatch, searchedQuery, areTokenNamesLocalized],
  );
  // A looked up address has no best match until its lookup ends, so the completion of the earlier results stays
  // until then rather than leaving and coming back. The Agent's chats may still give the best match, so while they are
  // searched a new completion shows at once, and none hides the earlier one only once they come. The sections are
  // rebuilt as their data arrives, and the completion stays the same object while it says the same.
  const decidedAutocompleteRef = useRef<SearchAutocomplete>();
  const isAutocompleteDecided = !isLoading && (Boolean(autocomplete) || !areFoundChatsPending);
  if (isAutocompleteDecided && !areDeepEqual(decidedAutocompleteRef.current, autocomplete)) {
    decidedAutocompleteRef.current = autocomplete;
  }
  const shownAutocomplete = decidedAutocompleteRef.current;

  const walletAccounts = useMemo(() => {
    const accounts: Array<[string, Account]> = [];
    for (const result of results) {
      if (result.kind === 'wallet') accounts.push([result.accountId, result.account]);
    }

    return accounts;
  }, [results]);

  // Only the wallets on the screen get their balances calculated
  const { balancesByAccountId } = useMultipleAccountsBalances({
    filteredAccounts: walletAccounts,
    sourceAccounts: networkAccounts,
    byAccountId,
    tokenInfo,
    settingsByAccountId,
    areTokensWithNoCostHidden,
    baseCurrency,
    currencyRates,
    stakingDefault,
    currentAccountId,
    currentAccountPerpsEquity,
  });

  // The search waits under the opened screen, and comes back when that screen closes soon. A result may open in
  // another section, so the section of the search is taken before it opens.
  const handleOpen = useLastCallback((result: SearchResult) => {
    if (result.kind === 'retryLookup') {
      retryLookup(result.target);
      return;
    }

    const shouldRestoreFocus = document.activeElement === inputRef.current;
    const originSection = selectOpenSection(getGlobal());
    const resultScreen = openSearchResult(result, query);

    if (resultScreen) {
      suspendSearch({
        query, rankingSnapshot, resultScreen, originSection, shouldRestoreFocus,
      });
    } else if (result.kind !== 'addonSearch') {
      closeSearch();
    }
  });

  const {
    activeIndex: navigationIndex,
    listRef,
    handleKeyDown,
    resetIndex,
    setActiveIndex,
  } = useKeyboardListNavigation(results.length > 0, RESULT_SELECTOR);

  // The arrows choose a row by its place among the rows on the screen, and the selection keeps the key of that row.
  // The rows are rebuilt as their data changes, token rows with each price update. Each new list then selects the row
  // with the same key, or nothing once that row is gone, so `Enter` opens only the row shown as selected. An index
  // that the arrows set counts the rows of the list rendered before it, as the new list was not on the screen yet.
  const selectedKeyRef = useRef<string>();
  useSyncEffectWithPrevDeps(([prevNavigationIndex, prevResultKeys = resultKeys]) => {
    if (navigationIndex === prevNavigationIndex) return;

    selectedKeyRef.current = navigationIndex >= 0 ? prevResultKeys[navigationIndex] : undefined;
  }, [navigationIndex, resultKeys]);

  const selectedKey = selectedKeyRef.current;
  const activeIndex = selectedKey ? resultKeys.indexOf(selectedKey) : -1;
  const resultIdPrefix = `${resultsId}-`;
  const selectedResultId = activeIndex >= 0 ? `${resultIdPrefix}${activeIndex}` : undefined;

  // The arrows go on from the place of the selected row in the new list
  useSyncEffect(() => {
    setActiveIndex(activeIndex);
  }, [activeIndex, navigationIndex, setActiveIndex]);

  useEffect(() => {
    resetIndex();
  }, [query, resetIndex]);

  // The sections of a new query start from the top, in the frame that paints them. The panel scrolls smoothly
  // (`.custom-scroll`), so it jumps there. A scroll is a layout read, as for the other screens that reset it.
  useLayoutEffect(() => {
    requestForcedReflow(() => {
      scrollRef.current!.scrollTo({ top: 0, behavior: 'instant' });
    });
  }, [searchedQuery]);

  // While the panel fades in, a list that changes as its data loads, as Chats does once the Agent's suggestions arrive,
  // shows at once and the fade hides the jump. Later the switches play out, the user's and the data's alike.
  const [isAppearing, , markAppeared] = useFlag(true);
  useTimeout(markAppeared, SEARCH_TRANSITION_DURATION_MS);

  // Within one query a section comes or leaves as its data arrives, as the best match does once an address lookup
  // ends. The sections below move from their old places and a new one is revealed, while the sections of a new
  // query replace the old ones at once.
  const sectionPlacesKey = sections.map(({ key }) => key).join('|');
  const sectionTopsRef = useRef<Map<string, number>>();

  useEffect(() => {
    const list = listRef.current;
    if (!list || !searchedQuery.trim()) {
      sectionTopsRef.current = undefined;
      return;
    }

    sectionTopsRef.current = new Map(sections.map(({ key }, index) => (
      [key, (list.children[index] as HTMLElement).offsetTop]
    )));
  }, [listRef, sections, searchedQuery]);

  useLayoutEffectWithPrevDeps(([prevPlacesKey, prevSearchedQuery]) => {
    const oldTops = sectionTopsRef.current;
    if (
      isAppearing || !oldTops || prevPlacesKey === undefined || prevPlacesKey === sectionPlacesKey
      || prevSearchedQuery !== searchedQuery
    ) return;

    const places = sectionPlacesKey.split('|');
    requestForcedReflow(() => {
      const elements = Array.from(listRef.current!.children) as HTMLElement[];
      const tops = elements.map((element) => element.offsetTop);
      const heights = elements.map((element) => element.offsetHeight);
      const borderRadii = elements.map((element, index) => (
        oldTops.has(places[index]) ? undefined : getClipBorderRadius(getComputedStyle(element))
      ));

      return () => {
        elements.forEach((element, index) => {
          const oldTop = oldTops.get(places[index]);
          if (oldTop === undefined) {
            animateHeightReveal(element, 0, heights[index], SECTION_SHIFT_DURATION_MS, borderRadii[index]);
          } else if (oldTop !== tops[index]) {
            animateShift(element, 0, oldTop - tops[index], SECTION_SHIFT_DURATION_MS);
          }
        });
      };
    });
  }, [sectionPlacesKey, searchedQuery, isAppearing, listRef]);

  const handleEmptyModeChange = useLastCallback((section: SearchEmptySection, mode: SearchEmptySectionMode) => {
    resetIndex();
    setSearchEmptySectionMode({ section, mode });
  });

  const handleClearSearchHistory = useLastCallback(() => {
    resetIndex();
    clearSearchHistory();
  });

  // An early `Enter` does nothing. A secret and an address never go to the web from here.
  const handleInputKeyDown = useLastCallback((e: KeyboardEvent) => {
    if (getIsInputMethodKey(e)) return;

    if (e.key !== 'Enter') {
      handleKeyDown(e);
      return;
    }

    const areSectionsCurrent = searchedQuery === query;
    const trimmedQuery = query.trim();
    if (!trimmedQuery && !(areSectionsCurrent && activeIndex >= 0)) return;

    e.preventDefault();
    if (!areSectionsCurrent || isLoading || isSecretKept) return;

    if (activeIndex >= 0) {
      handleOpen(results[activeIndex]);
    } else if (bestMatch) {
      handleOpen(bestMatch);
    } else if (!lookup) {
      handleOpen({ kind: 'searchWeb', query: trimmedQuery });
    }
  });

  // The field shows the lookup of a typed address with a spinner
  useEffect(() => {
    if (!isLoading) return undefined;

    onLoadingChange(true);

    return () => {
      onLoadingChange(false);
    };
  }, [isLoading, onLoadingChange]);

  // The field draws the completion after the typed text, and only while the results it comes from are shown. A new
  // completion replaces the previous one in one update, so the field never shows a frame without either.
  useEffect(() => {
    onAutocompleteChange(shownAutocomplete);
  }, [shownAutocomplete, onAutocompleteChange]);

  useEffect(() => () => {
    onAutocompleteChange();
  }, [onAutocompleteChange]);

  // The field keeps the focus, so it tells assistive technologies which row the arrows have selected
  useEffect(() => {
    onSelectedResultIdChange(selectedResultId);

    return () => {
      onSelectedResultIdChange();
    };
  }, [selectedResultId, onSelectedResultIdChange]);

  useEffect(() => {
    const input = inputRef.current!;
    input.addEventListener('keydown', handleInputKeyDown);

    return () => {
      input.removeEventListener('keydown', handleInputKeyDown);
    };
  }, [inputRef, handleInputKeyDown]);

  // A section of the empty query switches between its two lists, and Recent Searches clears them, as on Android
  function renderHeaderControl({ key, results: sectionResults, emptyMode }: SearchSection) {
    if (emptyMode) return <SearchModeSwitch emptyMode={emptyMode} onChange={handleEmptyModeChange} />;

    const isRecentBestMatch = key === 'bestMatch' && sectionResults[0]?.kind === 'recentSearch';
    if (key !== 'recentSearches' && !isRecentBestMatch) return undefined;

    return (
      <Button isSimple isText className={modeSwitchStyles.button} onClick={handleClearSearchHistory}>
        {lang('Clear All')}
      </Button>
    );
  }

  let firstIndex = 0;

  return (
    <div
      ref={scrollRef}
      className={buildClassName(styles.root, isPortrait ? styles.portrait : styles.landscape, 'custom-scroll')}
    >
      <div
        ref={listRef}
        id={resultsId}
        role="listbox"
        className={buildClassName(styles.sections, isPortrait && styles.sectionsPortrait)}
      >
        {sections.map((section, index) => {
          const sectionFirstIndex = firstIndex;
          firstIndex += section.results.length;

          return (
            <SearchResultSection
              key={section.key}
              section={section}
              firstIndex={sectionFirstIndex}
              activeIndex={activeIndex}
              resultIdPrefix={resultIdPrefix}
              hasSeparator={index > 0}
              headerControl={renderHeaderControl(section)}
              isModeSwitchAnimated={!isAppearing}
              baseCurrency={baseCurrency}
              perpsCurrency={perpsCurrency}
              perpsLiveContextById={perpsLiveContextById}
              isSensitiveDataHidden={isSensitiveDataHidden}
              areTokenNamesLocalized={areTokenNamesLocalized}
              areChainBadgesShown={areChainBadgesShown}
              walletBalancesByAccountId={balancesByAccountId}
              onOpen={handleOpen}
              onSupportClick={handleSupportClick}
            />
          );
        })}
      </div>
      {isSecretKept && (
        <div
          className={buildClassName(styles.secretNote, isPortrait && styles.secretNotePortrait)}
          data-testid={getTestId('search_secret_note')}
        >
          <i className={buildClassName(styles.secretNoteIcon, 'icon-lock')} aria-hidden />
          <span className={styles.secretNoteText}>{lang('$search_request_blocked_by_security_policy')}</span>
        </div>
      )}
      <AgentSupportRequestModal
        isOpen={hasSupport && hasSupportWalletAddresses !== undefined}
        hasWalletAddresses={hasSupportWalletAddresses === true}
        isSeparateChat
        canConfirm={supportHandoff?.requestState === 'resolved'}
        onClose={closeSupportRequest}
        onConfirm={confirmSupportRequest}
      />
    </div>
  );
}

export default memo(withGlobal<OwnProps>((global): StateProps => {
  const { settings } = global;
  const accountState = selectCurrentAccountState(global);
  const currentAccountId = selectCurrentAccountId(global);

  return {
    account: selectCurrentAccount(global),
    currentAccountId,
    isSupportConfigured: getIsSupportEntryVisible(global),
    catalogTokens: selectTokenInfoUserTokens(global),
    swapTokens: selectSwapTokens(global),
    trackedTokenIds: selectCurrentAccountSettings(global)?.importedTokenIds,
    nftsByAddress: accountState?.nfts?.byAddress,
    blacklistedNftAddresses: accountState?.blacklistedNftAddresses,
    whitelistedNftAddresses: accountState?.whitelistedNftAddresses,
    areUnverifiedNftsHidden: settings.areUnverifiedNftsHidden,
    catalogSites: global.exploreData?.sites,
    dapps: accountState?.dapps,
    perpsAssets: selectCanReadPerps(global) ? global.perps.market?.assets : undefined,
    perpsPositions: selectCurrentAccountPerps(global)?.snapshot?.positions,
    isAddonEnabled: selectIsAddonEnabled(global),
    addonFeaturedItems: getUiAddon()?.search?.selectFeatured(global),
    accounts: selectOrderedAccounts(global),
    isViewMode: selectIsCurrentAccountReadOnly(global),
    isSwapDisabled: selectIsSwapDisabled(global),
    isStakingDisabled: selectIsStakingDisabled(global),
    canBuyWithCard: Boolean(selectDefaultOnRampChain(global)),
    hasPassword: Boolean(selectHasPassword(global)),
    isMultichain: Boolean(currentAccountId) && selectIsMultichainAccount(global, currentAccountId),
    walletVersions: currentAccountId ? global.walletVersions?.byId[currentAccountId] : undefined,
    browserHistory: accountState?.browserHistory,
    browserHistoryDatesByUrl: accountState?.browserHistoryDatesByUrl,
    searchHistory: accountState?.searchHistory,
    network: selectCurrentNetwork(global),
    recentTokenIds: accountState?.recentTokenIds,
    recentPerpsAssetIds: accountState?.recentPerpsAssetIds,
    searchEmptySectionModes: settings.searchEmptySectionModes,
    baseCurrency: settings.baseCurrency,
    perpsCurrency: selectPerpsCurrency(global),
    perpsLiveContextById: selectCanReadPerps(global) ? global.perps.liveContextById : undefined,
    isSensitiveDataHidden: settings.isSensitiveDataHidden,
    areTokenNamesLocalized: settings.areTokenNamesLocalized,
    areChainBadgesShown: settings.areChainBadgesShown,
    networkAccounts: selectNetworkAccounts(global),
    byAccountId: global.byAccountId,
    tokenInfo: global.tokenInfo,
    settingsByAccountId: settings.byAccountId,
    areTokensWithNoCostHidden: settings.areTokensWithNoCostHidden,
    currencyRates: global.currencyRates,
    stakingDefault: global.stakingDefault,
    currentAccountPerpsEquity: currentAccountId ? selectAccountPerpsEquity(global, currentAccountId) : undefined,
  };
})(SearchPanel));
