import { PASSCODE_FAILURE_STORAGE_KEY, PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY } from '../config';

export const LOCAL_RECORD_KEYS = [PASSCODE_FAILURE_STORAGE_KEY, PENDING_SECRET_REMOVAL_LIST_STORAGE_KEY] as const;

type LocalRecordKey = typeof LOCAL_RECORD_KEYS[number];

type SaveRecord = (key: LocalRecordKey, value: string | undefined) => Promise<void>;

let fileRecords: { values: Map<LocalRecordKey, string>; save: SaveRecord } | undefined;

export function keepLocalRecordsInFile(values: Partial<Record<LocalRecordKey, string>>, save: SaveRecord) {
  let lastSave = Promise.resolve();

  fileRecords = {
    values: new Map(Object.entries(values) as [LocalRecordKey, string][]),
    save: (key, value) => {
      lastSave = lastSave.catch(() => undefined).then(() => save(key, value));
      return lastSave;
    },
  };
}

export function readLocalRecord(key: LocalRecordKey) {
  return fileRecords ? fileRecords.values.get(key) : localStorage.getItem(key) ?? undefined;
}

export async function writeLocalRecord(key: LocalRecordKey, value: string | undefined) {
  if (!fileRecords) {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);

    return;
  }

  const { values, save } = fileRecords;
  await save(key, value);

  if (value === undefined) values.delete(key);
  else values.set(key, value);
}
