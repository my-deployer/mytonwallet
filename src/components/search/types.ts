import type { UiAddonSearchItem } from '../../addons';
import type { AgentThreadListItemV2 } from '../../api/agentV2/protocol/types';
import type { AgentV2StarterHintEntryPoint } from '../../api/agentV2/types';
import type { ApiChain, ApiNft, ApiPerpsAccountPosition, ApiPerpsMarketAsset } from '../../api/types';
import type { VisibleNftCollection } from '../../global/helpers/nfts';
import type {
  Account, SearchEmptySection, SearchEmptySectionMode, SettingsState,
} from '../../global/types';
import type { TokenType } from '../../util/tokenSearch';
import type { AgentV2StarterHintsView } from '../agentV2/useAgentSuggestions';

export type SearchActionId = 'fund' | 'send' | 'swap' | 'earn' | 'buyWithCard';
type SearchSettingId = 'appearance' | 'notifications' | 'assets' | 'dapps' | 'language' | 'wallet-versions'
  | 'security' | 'subwallets' | 'hidden-nfts' | 'disclaimer' | 'about';
export type SearchLookupTarget = 'wallet' | 'token';

/** An app screen that the search finds by its title, the English key of the title, aliases and keywords */
export interface SearchAppEntry {
  titleKey: string;
  aliasKeys?: string[];
  /** English words that are matched as they are and never shown */
  keywords?: string[];
}

export interface SearchActionEntry extends SearchAppEntry {
  id: SearchActionId;
  iconClassName: string;
}

export interface SearchSettingEntry extends SearchAppEntry {
  id: SearchSettingId;
  state: SettingsState;
  subtitleKey?: string;
  iconUrl: string;
}

/** Every result carries what its row shows and what opening it needs */
export type SearchResult =
  // `isAtAddress` tells that the token is at the typed address. `swapToken` is its record in the swap list.
  | { kind: 'token'; token: TokenType; swapToken?: TokenType; isAtAddress?: boolean }
  | { kind: 'nft'; nft: ApiNft }
  | { kind: 'collection'; collection: VisibleNftCollection & { name: string } }
  // `pageUrls` are the links that the Explore catalog and the connected apps have for the app
  | {
    kind: 'app';
    url: string;
    name: string;
    description?: string;
    iconUrl?: string;
    isExternal?: boolean;
    isConnected?: boolean;
    pageUrls: string[];
  }
  // A Futures market, with the position of the current account in it
  | { kind: 'futuresMarket'; asset: ApiPerpsMarketAsset; position?: ApiPerpsAccountPosition }
  // `isFeatured` marks an item the addon shows at once, which matches at once and leads the ones it finds later
  | { kind: 'addonItem'; item: UiAddonSearchItem; isFeatured?: boolean }
  // Ends the addon's items with a way to its own search, which lists every match
  | { kind: 'addonSearch'; query: string }
  | { kind: 'wallet'; accountId: string; account: Account; isAtAddress?: boolean }
  // A wallet that is not saved
  | { kind: 'externalWallet'; chains: ApiChain[]; address: string; addressName?: string; domain?: string }
  | { kind: 'action'; entry: SearchActionEntry }
  | { kind: 'setting'; entry: SearchSettingEntry }
  | { kind: 'site'; url: string; title: string; isExternal?: boolean; visitedAt?: number }
  | { kind: 'recentSearch'; query: string; searchedAt: number }
  | { kind: 'chat'; item: AgentThreadListItemV2 }
  // Without a query, the row opens the Agent to start a new chat
  | { kind: 'askAgent'; query?: string; hintEntryPoint?: AgentV2StarterHintEntryPoint }
  | { kind: 'searchWeb'; query: string }
  // A typed link: `title` is the text as typed
  | { kind: 'openWebsite'; url: string; title: string }
  | { kind: 'openInApp'; url: string }
  | { kind: 'retryLookup'; target: SearchLookupTarget };

export type SearchSectionKey =
  | 'bestMatch'
  | 'viewWallet'
  | 'chats'
  | 'tokens'
  | 'collectibles'
  | 'apps'
  | 'futures'
  | 'addon'
  | 'wallets'
  | 'actions'
  | 'settings'
  | 'askAgent'
  | 'recentSearches'
  | 'sites'
  | 'searchWeb';

export interface SearchSection {
  key: SearchSectionKey;
  results: SearchResult[];
  /** The row that a skeleton stands before, while a request is pending */
  loadingIndex?: number;
  /** The Agent's suggested questions, shown as buttons in place of the rows */
  suggestions?: AgentV2StarterHintsView & { hasSupport?: boolean };
  emptyMode?: SearchSectionEmptyMode;
}

/** Which of its two lists a section of the empty query shows: the Recent one, or Suggest / Trending */
export interface SearchSectionEmptyMode {
  section: SearchEmptySection;
  mode: SearchEmptySectionMode;
  /** The modes the header offers: two make it a switch, a single one is only named */
  modes: SearchEmptySectionMode[];
}

/** The best match's completion of the typed text, which the search field draws right after the text */
export interface SearchAutocomplete {
  /** The typed text that the completion was found for */
  query: string;
  /** The rest of the best match title after `query` */
  rest: string;
  label: string;
  isAgent?: boolean;
}
