import type { AuthSetup } from '../types';
import type { CredentialParams } from './webAuthn';

import { EnclaveError } from '../errors';
import * as webAuthn from './webAuthn';

import BaseAuth from './BaseAuth';

const STORAGE_KEY = 'WebAuthnAuth:credentialParams';

export default class WebAuthnAuth extends BaseAuth {
  readonly type = 'biometric';
  readonly storageKeys = [STORAGE_KEY] as const;

  async setup(_passcode?: string, isLong?: boolean, usageCount?: number): Promise<AuthSetup> {
    try {
      const { params, secret } = await webAuthn.setup();

      return {
        session: await this.setupSession(secret, isLong, usageCount),
        entries: [[STORAGE_KEY, JSON.stringify(params)]],
      };
    } catch (err: any) {
      if (err?.message?.includes('privacy-considerations-client')) {
        throw new Error('Biometric setup failed.');
      }
      throw err;
    }
  }

  async authorize(isLong?: boolean, _passcode?: string, usageCount?: number) {
    const credentialParams = await this.#loadCredentialParams();
    const keyMaterial = await webAuthn.authorize(credentialParams);

    return this.setupSession(keyMaterial, isLong, usageCount);
  }

  async #loadCredentialParams(): Promise<CredentialParams> {
    const credentialParamsJson = await this.storage.getItem(STORAGE_KEY);
    if (!credentialParamsJson) {
      throw new EnclaveError('auth_not_configured', 'WebAuthnAuth: Missing credential params');
    }

    try {
      return JSON.parse(credentialParamsJson) as CredentialParams;
    } catch {
      throw new Error('WebAuthnAuth: Corrupted credential params');
    }
  }
}
