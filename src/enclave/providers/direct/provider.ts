import type { SimpleStorage } from '../../types';

import { IS_TELEGRAM_APP } from '../../../config';
import { CHANNEL_NAME } from '../../config';
import { createPostMessageInterface } from '../../../util/createPostMessageInterface';
import { getWalletStorageApi } from '../../../util/electronWalletStorage';
import { IS_ELECTRON } from '../../../util/windowEnvironment';
import * as enclaveApi from '../../enclave';
import * as legacyMigrationApi from '../../legacyMigration';
import * as secretRemoval from '../../secretRemoval';
import idbStorage from '../../storage/idb';

const enclaveRpcApi = {
  ...enclaveApi,
  ...legacyMigrationApi,
  duplicateSecret: secretRemoval.duplicateSecret,
  removeSecret: secretRemoval.removeSecret,
  prepareSecretRemovals: secretRemoval.prepareSecretRemovals,
  cancelSecretRemovals: secretRemoval.cancelSecretRemovals,
  settleSecretRemovals: secretRemoval.settleSecretRemovals,
};

createPostMessageInterface(enclaveRpcApi, CHANNEL_NAME, window, true, true);

if (!getWalletStorageApi()) {
  void setupEnclaveStorage(idbStorage);
}

void (async () => {
  const { default: BiometricAuthClass } = IS_TELEGRAM_APP
    ? await import('../../auth/TelegramAuth')
    : (IS_ELECTRON
      ? await import('../../auth/ElectronAuth')
      : await import('../../auth/WebAuthnAuth')
    );

  void enclaveApi.setupBiometricAuthClass(BiometricAuthClass);
})();

export async function setupEnclaveStorage(storage: SimpleStorage) {
  await enclaveApi.setupStorage(storage);
  await secretRemoval.removePendingSecrets();
}
