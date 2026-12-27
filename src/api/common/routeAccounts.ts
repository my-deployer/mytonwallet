import type { ApiAccountAny } from '../types';

/**
 * Mnemonic wallets without MFA: each hop after the first is signed without the user, when it is ready. A wallet imported
 * from a private key is left out, as the route's contract offers routes to mnemonic wallets alone
 */
export function canAccountTakeRoutes(account: ApiAccountAny) {
  if (account.type !== 'bip39' && account.type !== 'ton') return false;
  if (account.type === 'bip39' && account.isPrivateKeyBased) return false;
  return !Object.values(account.byChain).some((wallet) => wallet && 'mfa' in wallet && wallet.mfa);
}
