import type { ApiAccountAny, ApiAccountWithMnemonic } from '../types';

import { getChainConfig, getSupportedChains } from '../../util/chain';
import { isBackendAuthTokenValid } from '../chains/ton/backendAuth';
import { storage } from '../storages';

/**
 * The multichain upgrade: an account with a secret gets the wallets of the chains it lacks and the TON backend auth
 * token it lacks. Both are made from the secret, so `runSecretMigrations` finishes the migration after the
 * password. Here, on init, it clears the auth tokens that fail to verify, so the upgrade signs them again, and
 * finishes the migration when no account needs its secret. It answers whether the migration is finished.
 */
export async function start() {
  const accounts: Record<string, ApiAccountAny> | undefined = await storage.getItem('accounts');

  if (!accounts) return true;

  let hasChanges = false;

  for (const account of Object.values(accounts)) {
    if (account.type !== 'bip39' && account.type !== 'ton') continue;

    const tonWallet = account.byChain.ton;
    // A Telegram wallet signs its token with the rotated key, which the storage does not keep: its stored key is
    // the anchor one, so the check would drop a valid token
    if (!tonWallet?.authToken || !tonWallet.publicKey || tonWallet.version === 'telegram') continue;

    // Older subwallet creation could retain a parent signature after TON identity changed, which backend auth rejects
    if (!isBackendAuthTokenValid(tonWallet.authToken, tonWallet.publicKey)) {
      delete tonWallet.authToken;
      hasChanges = true;
    }
  }

  if (hasChanges) {
    await storage.setItem('accounts', accounts);
  }

  return !findMultichainUpgradeCandidates(accounts).length;
}

export function findMultichainUpgradeCandidates(accounts: Record<string, ApiAccountAny>) {
  const supportedChains = getSupportedChains();

  return Object.entries(accounts).filter(([, account]) => {
    if (account.type !== 'bip39' && account.type !== 'ton') return false;

    const hasMissingChains = account.type === 'bip39'
      && account.byChain.ton?.version !== 'telegram'
      && supportedChains.some(
        (chain) => !account.byChain?.[chain]?.derivation && getChainConfig(chain).isSubwalletsSupported,
      );

    const tonWallet = account.byChain?.ton;
    const hasMissingAuthToken = Boolean(tonWallet?.publicKey && !tonWallet.authToken);

    return hasMissingChains || hasMissingAuthToken;
  }) as [string, ApiAccountWithMnemonic][];
}
