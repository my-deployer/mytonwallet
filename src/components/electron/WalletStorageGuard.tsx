import React, { memo } from '../../lib/teact/teact';

import type { StorageGuardContent } from '../StorageGuardScreen';

import { APP_NAME } from '../../config';
import buildClassName from '../../util/buildClassName';
import { keepDamagedCopies } from '../../util/electronWalletStartup';
import { getWalletStorageApi } from '../../util/electronWalletStorage';

import useFlag from '../../hooks/useFlag';
import useLastCallback from '../../hooks/useLastCallback';

import StorageGuardScreen from '../StorageGuardScreen';
import Button from '../ui/Button';

import authStyles from '../auth/Auth.module.scss';
import guardStyles from '../StorageGuardScreen.module.scss';
import styles from './WalletStorageGuard.module.scss';

interface OwnProps {
  damagedCopyPaths: string[];
}

const CONTENT: StorageGuardContent = {
  title: 'Part of the wallet file was damaged',
  sentences: [
    `${APP_NAME} kept everything it could read.`,
    'The damaged copy stays in this folder until you delete it, here or later by hand:',
  ],
};

const DELETE_CONFIRMATION = 'Delete the damaged copy? Whatever it still holds will be gone for good.';
const DELETE_ERROR = 'Couldn’t delete the damaged copy. Please try again.';
const KEEP_ERROR = 'Couldn’t save your choice to keep the damaged copy. Please try again.';

function WalletStorageGuard({ damagedCopyPaths }: OwnProps) {
  const [isDeleteConfirming, markDeleteConfirming, unmarkDeleteConfirming] = useFlag();
  const [isBusy, markBusy, unmarkBusy] = useFlag();
  const [hasFailed, markFailed, clearFailure] = useFlag();

  const handleToggleConfirmation = useLastCallback(() => {
    clearFailure();
    if (isDeleteConfirming) unmarkDeleteConfirming();
    else markDeleteConfirming();
  });

  const handleKeepClick = useLastCallback(() => {
    void runAndReload(() => keepDamagedCopies(damagedCopyPaths));
  });

  const handleDeleteClick = useLastCallback(() => {
    void runAndReload(() => getWalletStorageApi()!.removeDamagedWalletStorage(damagedCopyPaths));
  });

  async function runAndReload(action: () => Promise<void>) {
    clearFailure();
    markBusy();

    try {
      await action();
      window.location.reload();
    } catch {
      markFailed();
      unmarkBusy();
    }
  }

  function renderActions() {
    if (isDeleteConfirming) {
      return (
        <>
          <p className={guardStyles.description}>{DELETE_CONFIRMATION}</p>
          <div className={buildClassName(authStyles.buttons, guardStyles.buttons)}>
            <Button isPrimary isDestructive isDisabled={isBusy} className={authStyles.btn} onClick={handleDeleteClick}>
              Delete
            </Button>
            <Button
              isText
              isDisabled={isBusy}
              className={buildClassName(authStyles.btn, authStyles.btn_text)}
              onClick={handleToggleConfirmation}
            >
              Cancel
            </Button>
          </div>
        </>
      );
    }

    return (
      <div className={buildClassName(authStyles.buttons, guardStyles.buttons)}>
        <Button isPrimary isDisabled={isBusy} className={authStyles.btn} onClick={handleKeepClick}>
          Keep and Continue
        </Button>
        <Button
          isText
          isDisabled={isBusy}
          className={buildClassName(authStyles.btn, authStyles.btn_text)}
          onClick={handleToggleConfirmation}
        >
          Delete Damaged Copy
        </Button>
      </div>
    );
  }

  return (
    <StorageGuardScreen content={CONTENT}>
      {damagedCopyPaths.map((path) => (
        <code key={path} className={styles.path}>{path}</code>
      ))}
      {hasFailed && (
        <p role="alert" className={guardStyles.description}>{isDeleteConfirming ? DELETE_ERROR : KEEP_ERROR}</p>
      )}
      {renderActions()}
    </StorageGuardScreen>
  );
}

export default memo(WalletStorageGuard);
