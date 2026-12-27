import type { AuthType, EnclaveSession } from '../global/types';
import type ElectronAuth from './auth/ElectronAuth';
import type PasscodeAuth from './auth/PasscodeAuth';
import type TelegramAuth from './auth/TelegramAuth';
import type WebAuthnAuth from './auth/WebAuthnAuth';

export type StorageKey = (
  `encryptedMasterKey:auth-${AuthType}` | `encryptedSecret#${string}`
  | 'PasscodeAuth:salt' | 'PasscodeAuth:verifierSalt' | 'PasscodeAuth:verifier' | 'PasscodeAuth:opensMasterKey'
  | 'ElectronAuth:encryptedKeyMaterial' | 'ElectronAuth:keychainAccount' | 'WebAuthnAuth:credentialParams'
  );
export type StorageValue = string;

export interface SimpleStorage {
  getItem: (name: StorageKey) => Promise<StorageValue | undefined>;
  setItem: (name: StorageKey, value: any) => Promise<void>;
  /** Writes all entries or none of them. An entry whose value is `undefined` removes its key. */
  setItems: (entries: [StorageKey, StorageValue | undefined][]) => Promise<void>;
  removeItem: (name: StorageKey) => Promise<void>;
  clear: () => Promise<void>;
  getAllKeys: () => Promise<StorageKey[]>;
  pendingRepair?: {
    keys: ReadonlySet<string>;
    refusedKeys: ReadonlySet<string>;
    verify: (decrypt: (value: string) => Promise<string>) => Promise<void>;
  };
}

export interface AuthSetup {
  session: EnclaveSession;
  /** Written in the same `setItems` call as the master key wrapped for this auth; `undefined` removes the key */
  entries: [StorageKey, StorageValue | undefined][];
}

export type AuthRecords = Partial<Record<StorageKey, StorageValue>>;

export type AnyAuth =
  | ElectronAuth
  | PasscodeAuth
  | TelegramAuth
  | WebAuthnAuth;

export type AnyAuthClass =
  | typeof ElectronAuth
  | typeof PasscodeAuth
  | typeof TelegramAuth
  | typeof WebAuthnAuth;

export type AnyBiometricAuthClass = Exclude<AnyAuthClass, PasscodeAuth>;
