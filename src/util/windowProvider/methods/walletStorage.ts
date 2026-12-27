import type { WalletStorageArea } from '../../../electron/types';

import { checkIsRecord } from '../../checkIsRecord';
import { getIsWalletStorageActive } from '../../electronWalletStorage';
import { decodeText } from '../../walletStorageValues';

type WorkerWalletStorageArea = Extract<WalletStorageArea, 'sdk' | 'walletConnect'>;

const WORKER_AREAS = new Set<string>(['sdk', 'walletConnect'] satisfies WorkerWalletStorageArea[]);

export async function walletStoragePrepareSwaps() {
  if (!getIsWalletStorageActive()) return;

  const { cleanUpWalletCopies } = await import('../../electronWalletCopies');
  if (!await cleanUpWalletCopies()) throw new Error('Could not compare wallet copies');
}

export function walletStorageRead(area: WorkerWalletStorageArea, keys?: string[]) {
  assertIsWorkerArea(area);

  const read = window.electron!.readWalletStorage!(area, keys);
  if (area !== 'sdk' || (keys && !keys.includes('layerzeroSwaps'))) return read;

  return read.then((values) => {
    if (values.layerzeroSwaps === undefined) return values;

    const swaps = JSON.parse(values.layerzeroSwaps);
    for (const [id, swap] of Object.entries(swaps)) {
      if (checkIsConflict(swap)) delete swaps[id];
    }

    return { ...values, layerzeroSwaps: JSON.stringify(swaps) };
  });
}

export function walletStorageWrite(
  area: WorkerWalletStorageArea, values: Record<string, string | null>, shouldClear = false,
) {
  assertIsWorkerArea(area);

  if (area === 'sdk' && Object.hasOwn(values, 'layerzeroSwaps')) {
    return writeWithSavedSwaps(values, shouldClear);
  }

  return window.electron!.writeWalletStorage!({ ...(shouldClear && { clear: [area] }), set: { [area]: values } });
}

// The worker cannot read the conflicting entries, so its update must leave them untouched
async function writeWithSavedSwaps(values: Record<string, string | null>, shouldClear: boolean) {
  const api = window.electron!;
  const saved = await api.readWalletStorage!('sdk', ['layerzeroSwaps']);
  const swaps = JSON.parse(values.layerzeroSwaps ?? '{}');

  for (const [id, swap] of Object.entries(decodeText(saved.layerzeroSwaps) ?? {})) {
    if (!checkIsConflict(swap)) continue;
    if (Object.hasOwn(swaps, id)) throw new Error('LayerZero swap journal conflict');

    swaps[id] = swap;
  }

  const sdk = { ...values, layerzeroSwaps: Object.keys(swaps).length ? JSON.stringify(swaps) : values.layerzeroSwaps };
  await api.writeWalletStorage!({ ...(shouldClear && { clear: ['sdk'] }), set: { sdk } });
}

function checkIsConflict(swap: unknown) {
  return checkIsRecord(swap) && Object.hasOwn(swap, 'conflictingJournals');
}

function assertIsWorkerArea(area: string) {
  if (!WORKER_AREAS.has(area)) throw new Error('Invalid wallet storage area');
}
