import { getGlobal, setGlobal } from '../../global';

import type { SimpleStorage, StorageKey } from '../types';

import { SECRET_STORAGE_KEY_PREFIX } from '../config';
import { confirmRepairedAccounts, PENDING_REPAIR_KEY, REFUSED_REPAIR_KEY } from '../../util/electronUiCache';
import { readWalletStorage, writeWalletStorage } from '../../util/electronWalletStorage';
import { pick } from '../../util/iteratees';
import { getSecretFingerprints, getSecretKeys } from '../../util/storedWallet';
import { callApiWithThrow } from '../../api';
import { LAST_STATE_VERSION_WITHOUT_SECRETS } from '../../api/common/stateVersion';

const AREA = 'enclave';

export default function createElectronEnclaveStorage(
  pending: Record<string, unknown>, refused: unknown = [],
): SimpleStorage {
  const keys = new Set(getSecretKeys(pending));
  const refusedKeys = new Set<string>(Array.isArray(refused) ? refused.filter((key) => keys.has(key)) : []);

  function getRepairRecords(remaining: string[]) {
    const remainingRefused = remaining.filter((key) => refusedKeys.has(key));

    return {
      [PENDING_REPAIR_KEY]: remaining.length ? pick(pending, remaining) : undefined,
      [REFUSED_REPAIR_KEY]: remainingRefused.length ? remainingRefused : undefined,
    };
  }

  async function save(enclave?: Record<string, string | undefined>) {
    const removed = getSecretKeys(pending).filter((key) => !enclave || Object.hasOwn(enclave, key));
    const remaining = [...keys].filter((key) => !removed.includes(key));

    await writeWalletStorage({
      clear: enclave ? undefined : [AREA],
      set: {
        ...(enclave && { enclave }),
        ...(removed.length && { local: getRepairRecords(remaining) }),
      },
    });

    for (const key of removed) keys.delete(key);
  }

  async function getStateVersionForReleased() {
    const { stateVersion } = await readWalletStorage('sdk', ['stateVersion']);
    return Number(stateVersion) > LAST_STATE_VERSION_WITHOUT_SECRETS ? LAST_STATE_VERSION_WITHOUT_SECRETS : undefined;
  }

  async function verify(decrypt: (value: string) => Promise<string>) {
    const enclave = await readWalletStorage(AREA, [...keys]);
    const fingerprints = await getSecretFingerprints(enclave);
    const confirmed: string[] = [];
    let hasNewRefusals = false;

    for (const key of keys) {
      const isMatching = await checkSecret(key);
      if (isMatching) confirmed.push(key);

      if (isMatching === false && !refusedKeys.has(key)) {
        refusedKeys.add(key);
        hasNewRefusals = true;
      }
    }

    if (!confirmed.length) {
      if (hasNewRefusals) await writeWalletStorage({ set: { local: getRepairRecords([...keys]) } });
      return;
    }

    const stateVersion = await getStateVersionForReleased();

    confirmRepairedAccounts(confirmed.map((key) => key.slice(SECRET_STORAGE_KEY_PREFIX.length)));
    for (const key of confirmed) keys.delete(key);

    await window.electron?.flushStorage?.();
    await writeWalletStorage({
      set: { local: getRepairRecords([...keys]), ...(stateVersion && { sdk: { stateVersion } }) },
    });

    if (stateVersion) setGlobal({ ...getGlobal(), apiStateVersion: stateVersion });

    async function checkSecret(key: string) {
      if (!fingerprints[key] || fingerprints[key] !== pending[key]) return false;

      let secret: string;
      try {
        secret = await decrypt(enclave[key]);
      } catch {
        return false;
      }

      try {
        return await callApiWithThrow('checkAccountSecret', key.slice(SECRET_STORAGE_KEY_PREFIX.length), secret);
      } catch {
        return undefined;
      }
    }
  }

  return {
    async getItem(name) {
      const { [name]: value } = await readWalletStorage(AREA, [name]);
      return value;
    },
    setItem: (name, value) => save({ [name]: value }),
    setItems: (entries) => save(Object.fromEntries(entries)),
    removeItem: (name) => save({ [name]: undefined }),
    clear: () => save(),
    getAllKeys: async () => Object.keys(await readWalletStorage(AREA)) as StorageKey[],
    pendingRepair: { keys, refusedKeys, verify },
  };
}
