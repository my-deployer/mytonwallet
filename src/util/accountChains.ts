import type { ApiAccountAny, ApiChain } from '../api/types';
import type { Account, AccountChain } from '../global/types';

import { mapValues } from './iteratees';

export function getAccountChains(account: ApiAccountAny): Partial<Record<ApiChain, AccountChain>> {
  return mapValues(account.byChain, (wallet) => ({
    address: wallet.address,
    derivation: wallet.derivation,
    ledgerIndex: account.type === 'ledger' ? wallet.index : undefined,
    version: (wallet as { version?: AccountChain['version'] }).version,
    mfa: (wallet as { mfa?: AccountChain['mfa'] }).mfa,
  }));
}

export function migrateAccountTypes(byId: Record<string, Account & { isHardware?: boolean }>) {
  for (const account of Object.values(byId)) {
    account.type ??= account.isHardware ? 'hardware' : 'mnemonic';

    delete account.isHardware;
  }
}

export function migrateAccountChains(byId: Record<string, Account & {
  addressByChain?: Partial<Record<ApiChain, string>>;
  domainByChain?: Partial<Record<ApiChain, string>>;
  isMultisigByChain?: Partial<Record<ApiChain, boolean>>;
}>) {
  for (const account of Object.values(byId)) {
    if (account.byChain) continue;

    account.byChain = mapValues(account.addressByChain ?? {}, (address, chain) => ({
      address,
      domain: account.domainByChain?.[chain as ApiChain],
      isMultisig: account.isMultisigByChain?.[chain as ApiChain] || undefined,
    }));

    delete account.addressByChain;
    delete account.domainByChain;
    delete account.isMultisigByChain;
  }
}
