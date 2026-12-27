import type { ElementRef, FC, TeactNode } from '../lib/teact/teact';

import type { ApiOperation, ApiTokenWithPrice, ApiTransaction } from '../api/types';
import type { OperationDisplayData } from '../global/helpers/operationDisplay';
import type {
  Account, AddonId, AddonProviderTerms, GlobalState, LangCode, NavigationTab,
} from '../global/types';
import type { LangFn } from '../util/langProvider';

/**
 * Code that some trees leave out, which the shared UI reaches only through this interface. An addon module is
 * `src/components/<name>/addon.ts` with a `UiAddon` as its default export. Importing it registers the addon's
 * action handlers; its state and types join the shared ones by declaration merging with `global/types.ts`.
 */
export interface UiAddon {
  /** The addon's navigation tab, which the saved tab order keeps */
  id: AddonId;
  /** A build that leaves the addon out at build time never shows it, nor puts its tab in the saved order */
  isBuilt?: boolean;
  isEnabled: (global: GlobalState) => boolean;
  /** The tab content: an app state in portrait and a content tab in landscape */
  Screen: FC<{ isActive?: boolean }>;
  /** Modals and toasts, rendered while the addon is enabled */
  Overlays?: FC;
  /** Rows the addon adds to the overrides of Developer Options, shown while it is enabled */
  DeveloperOptions?: FC;
  tab: {
    label: string;
    /** A new tab goes right after the first of these a saved order has */
    anchors: NavigationTab[];
    icons: Record<'light' | 'dark', UiAddonTabIcons>;
  };
  /** The addon's shortcut in Explore on the wallet home */
  explore: {
    description: string;
    iconClassName: string;
    renderGlyph: () => TeactNode;
  };
  wallet?: {
    /** Above the overview, in both orientations */
    Header?: FC<{ className?: string }>;
    /** The portrait overview section */
    Section?: FC;
    /** The landscape overview cell, shown while `selectCount` is positive */
    cell?: {
      Content: FC;
      selectCaption: (global: GlobalState) => string;
      selectCount: (global: GlobalState, accountId: string) => number;
      showAll: NoneToVoidFunction;
    };
  };
  activity?: {
    /** What `getTransferLabel` needs, passed down the activity list */
    selectTransferData: (global: GlobalState) => unknown;
    getTransferLabel: (transaction: ApiTransaction, data: unknown, context: UiAddonTransferContext) => (
      UiAddonTransferLabel | undefined
    );
  };
  /** The addon's long operations among the banners that follow operations, and on their transfers in Activity */
  operations?: UiAddonOperations;
  /** Opens what a success toast of the addon names as its `addon` target */
  openToastTarget?: (data: unknown) => void;
  /** The addon's items in the app's search, and the search of its own section */
  search?: UiAddonSearch;
  /** Handlers of the dialog actions the addon adds */
  dialogActions?: Record<string, NoneToVoidFunction>;
  /** Versions of the provider terms the addon adds, keyed by `ProviderTerms` */
  providerTermsVersions?: Record<keyof AddonProviderTerms, number>;
  /** Applied as an account's operations change, with what they were before */
  onOperationsUpdate?: (
    global: GlobalState, accountId: string, previous: ApiOperation[], next: ApiOperation[],
  ) => GlobalState;
  /** Called with the operations of an account seen completing */
  onOperationsComplete?: (global: GlobalState, accountId: string, operations: ApiOperation[]) => void;
  /** Applied when the app locks */
  onLock?: (global: GlobalState) => GlobalState;
  /** Applied when the backend config turns the addon off */
  onDisable?: (global: GlobalState) => GlobalState;
  /** Called when the addon's tab is picked while it is already open, or from the wallet */
  onTabReset?: (global: GlobalState) => GlobalState;
  /** Global state keys kept in the cache */
  cachedKeys?: (keyof GlobalState)[];
  /** Applied to the cached state before it is saved */
  reduceCache?: (cached: GlobalState, global: GlobalState) => GlobalState;
}

export interface UiAddonOperations {
  /** The kinds of long operation the addon adds, by `ApiOperation['kind']`, which the shared banners show */
  kinds: Record<string, UiAddonOperationKind>;
  /** How each kind reads on its banner and what the banner's buttons do, by kind, loaded once one shows */
  loadViews: () => Promise<Record<string, UiAddonOperationView>>;
  /**
   * The operations whose banners wait, keeping their slots, while a toast or a confirmation of the addon shows them.
   * The same reference while they stay the same.
   */
  selectHeldIds: (global: GlobalState, operations: ApiOperation[]) => readonly string[];
  /** The activity whose transfer started the operation, which shows how the operation goes */
  getActivityId: (operation: ApiOperation) => string | undefined;
}

export interface UiAddonOperationKind {
  /** The tokens the operation moves, whose pages show its banner */
  getTokenIds: (operation: ApiOperation) => string[];
  /** The Futures market the operation trades, whose page shows its banner, as the Futures screen then does */
  getFuturesAssetId?: (operation: ApiOperation) => string | undefined;
}

export interface UiAddonOperationView {
  /**
   * Undefined for an operation the kind can't show; `buildOperationDisplayData` applies the shared rules. With
   * `isSensitiveDataHidden`, no amount shows
   */
  buildDisplayData: (
    lang: LangFn, operation: ApiOperation, options?: { isSensitiveDataHidden?: boolean },
  ) => OperationDisplayData | undefined;
  /** Opens the operation's screen, or the confirmation it waits for */
  open: (operation: ApiOperation) => void;
  /** Continues one that waits for the user */
  finish: (operation: ApiOperation) => void;
  /** Starts again what stopped */
  retry: (operation: ApiOperation) => void;
}

export interface UiAddonSearch {
  /** Replaces the app's search in the addon's section, where it finds the addon's items alone */
  Panel: FC<UiAddonSearchPanelProps>;
  /** The placeholder of the search field in the addon's section */
  placeholder: string;
  /** The row that passes the query on to `Panel` */
  showAllLabel: string;
  /** Called as the app's search opens while the addon is enabled */
  onOpen?: (global: GlobalState) => void;
  /** The items the addon's home shows, in its order, which match by title as soon as a query is typed */
  selectFeatured: (global: GlobalState) => UiAddonSearchItem[] | undefined;
  /** The query `find` gets, empty for one too short to search */
  normalizeQuery: (query: string) => string;
  /** The items found for the typed text, best first, or nothing once the read fails */
  find: (text: string, langCode?: LangCode) => Promise<UiAddonSearchItem[] | undefined>;
  renderItem: (data: unknown) => UiAddonSearchItemParts;
  openItem: (data: unknown) => void;
  /** Opens `Panel` with the query in the addon's section */
  openSearch: (query: string) => void;
  /** The screen an opened item shows is still open */
  selectIsItemOpen: (global: GlobalState) => boolean;
}

export interface UiAddonSearchPanelProps {
  text: string;
  inputRef: ElementRef<HTMLInputElement>;
  resultsId: string;
}

export interface UiAddonSearchItem {
  originalTitle?: string;
  /** Unique among the addon's items */
  key: string;
  title: string;
  data: unknown;
}

export interface UiAddonSearchItemParts {
  icon: TeactNode;
  subtitle?: TeactNode;
  endText?: string;
}

export interface UiAddonTabIcons {
  icon: string;
  solid: string;
  preview: string;
  previewSolid: string;
}

export interface UiAddonTransferContext {
  token?: ApiTokenWithPrice;
  accounts?: Record<string, Account>;
}

export interface UiAddonTransferLabel {
  title: string;
  direction: 'deposit' | 'withdrawal';
}

let uiAddon: UiAddon | undefined;

// `global/actions/index.ts` sets the addon, so that a shared module importing this one never pulls its code in a cycle
export function setUiAddons(list: UiAddon[]) {
  const built = list.filter(({ isBuilt }) => isBuilt !== false);
  if (built.length > 1) throw new Error('The UI has a slot for one addon');
  uiAddon = built[0];
}

export function getUiAddon() {
  return uiAddon;
}

export function isAddonTab(tab: NavigationTab): tab is AddonId {
  return tab === uiAddon?.id;
}

export function selectIsAddonEnabled(global: GlobalState) {
  return uiAddon?.isEnabled(global) ?? false;
}
