import type { AuthSetup } from '../types';

import { base64FromBuffer, bufferFromBase64 } from '../../util/casting';
import { randomBytes } from '../../util/random';
import { EnclaveError } from '../errors';
import { clearBiometricCredentials, setBiometricCredentials, verifyIdentity } from './telegram';

import BaseAuth from './BaseAuth';

const KEY_MATERIAL_BYTES = 32;

// Telegram shares one token across all instances, including the one created after a reset
let isClearingToken = false;

export default class TelegramAuth extends BaseAuth {
  readonly type = 'biometric';
  readonly storageKeys = [];

  async setup(_passcode?: string, isLong?: boolean, usageCount?: number): Promise<AuthSetup> {
    if (isClearingToken) {
      throw new EnclaveError('auth_setup_in_progress', 'Telegram is still clearing the previous biometric token');
    }

    const keyMaterial = Buffer.from(randomBytes(KEY_MATERIAL_BYTES));
    const keyMaterialBase64 = base64FromBuffer(keyMaterial);
    await setBiometricCredentials(keyMaterialBase64); // TODO → `storeSecret`

    return { session: await this.setupSession(keyMaterial, isLong, usageCount), entries: [] };
  }

  async authorize(isLong?: boolean, _passcode?: string, usageCount?: number) {
    const { token: keyMaterialBase64 } = await verifyIdentity();
    const keyMaterial = bufferFromBase64(keyMaterialBase64);

    return this.setupSession(keyMaterial, isLong, usageCount);
  }

  async destroy() {
    this.clearSessions();
    if (isClearingToken) return;

    isClearingToken = true;
    try {
      await clearBiometricCredentials();
    } finally {
      isClearingToken = false;
    }
  }
}
