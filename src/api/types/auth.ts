import type { getAccountChains } from '../../util/accountChains';

export interface ApiAuthImportViewAccountResult {
  accountId: string;
  title?: string;
  byChain: ReturnType<typeof getAccountChains>;
  isTemporary?: true;
}
