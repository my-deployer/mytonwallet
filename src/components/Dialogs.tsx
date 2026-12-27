import React, { type FC, memo, useEffect, useRef } from '../lib/teact/teact';
import { getActions, getGlobal, withGlobal } from '../global';

import type { DialogAction, DialogType } from '../global/types';

import { EXPORT_LOGS_TITLE, exportLogs, prepareLogs } from '../global/helpers/logsExport';
import renderText from '../global/helpers/renderText';
import { selectCurrentAccountId } from '../global/selectors';
import getTestId from '../util/getTestId';
import { pick } from '../util/iteratees';
import { getTranslation } from '../util/langProvider';
import { openUrl } from '../util/openUrl';
import { getUiAddon } from '../addons';

import useFlag from '../hooks/useFlag';
import useLang from '../hooks/useLang';
import useLastCallback from '../hooks/useLastCallback';

import Button from './ui/Button';
import Modal from './ui/Modal';

import modalStyles from './ui/Modal.module.scss';

type StateProps = {
  dialogs: DialogType[];
};

type PreparedLogs = {
  context: ReturnType<typeof getLogsContext>;
  data: ReturnType<typeof prepareLogs>;
};

const Dialogs: FC<StateProps> = ({ dialogs }) => {
  const { dismissDialog } = getActions();

  const lang = useLang();
  const [isModalOpen, openModal, closeModal] = useFlag();
  const logsRef = useRef<PreparedLogs>();

  const dialog = dialogs[dialogs.length - 1];
  const title = lang(dialog?.title ?? 'Something went wrong');

  const buttons = dialog?.buttons ?? { confirm: {} };
  const hasCancel = Boolean(dialog?.buttons?.cancel);
  const defaultConfirmTitle = buttons.confirm.action === 'exportLogs' ? EXPORT_LOGS_TITLE : 'OK';
  const confirmTitle = lang(buttons.confirm.title ?? defaultConfirmTitle);
  const cancelTitle = hasCancel ? lang(buttons.cancel?.title ?? 'Cancel') : undefined;

  const handleClose = useLastCallback(() => {
    // The confirm button remains in the DOM during the closing animation.
    logsRef.current = undefined;
    closeModal();
  });

  const handleAction = useLastCallback(() => {
    const { action } = buttons.confirm;
    if (action) {
      executeDialogAction(action, dialog, logsRef.current);
    }

    if (!buttons.confirm.shouldStayOpen) {
      handleClose();
    }
  });

  useEffect(() => {
    logsRef.current = undefined;
    if (!dialog) {
      closeModal();
      return;
    }

    // Collected while the dialog is being read, so a slow worker does not outlast the click's user activation
    if (dialog.buttons?.confirm.action === 'exportLogs') {
      logsRef.current = { context: getLogsContext(dialog), data: prepareLogs() };
    }
    openModal();
  }, [dialog]);

  if (!dialog) {
    return undefined;
  }

  return (
    <Modal
      isOpen={isModalOpen}
      isCompact
      title={title}
      noBackdropClose={dialog.noBackdropClose}
      isInAppLock={dialog.isInAppLock}
      onClose={handleClose}
      onCloseAnimationEnd={dismissDialog}
    >
      <div data-testid={getTestId('dialog_message')}>
        {
          typeof dialog.message === 'string'
            ? renderText(lang(dialog.message, dialog.entities))
            : dialog.message
        }
      </div>
      <div className={modalStyles.footerButtons}>
        {hasCancel && <Button onClick={handleClose}>{cancelTitle}</Button>}
        <Button
          isPrimary
          isDestructive={buttons.confirm.isDestructive}
          testId={getTestId('dialog_action')}
          onClick={handleAction}
        >
          {confirmTitle}
        </Button>
      </div>
    </Modal>
  );
};

export default memo(withGlobal(
  (global): StateProps => pick(global, ['dialogs']),
)(Dialogs));

function getLogsContext(dialog: DialogType) {
  const global = getGlobal();
  if (dialog.isInAppLock || global.isAppLockActive || !global.currentAccountId) return {};

  return { currentAccountId: selectCurrentAccountId(global), accountsById: global.accounts?.byId };
}

function executeDialogAction(action: DialogAction, dialog: DialogType, logs?: PreparedLogs) {
  switch (action) {
    case 'openReturnUrl': {
      getActions().closeLoadingOverlay();
      // Close the wake placeholder skeleton (if any) when returning to the dapp.
      getActions().closeDappTransfer();
      void openUrl(dialog.entities!.url, { isExternal: true });
      break;
    }

    case 'exportLogs': {
      if (!logs) return;
      const context = getLogsContext(dialog);
      // A lock or account change invalidates logs prepared while the dialog was open.
      const prepared = logs.context.currentAccountId === context.currentAccountId
        && logs.context.accountsById === context.accountsById ? logs.data : undefined;
      void exportLogs(context, prepared)
        .then((isCopied) => {
          if (isCopied) {
            getActions().showToast({ message: getTranslation('Logs Copied'), icon: 'icon-copy' });
          }
        });
      break;
    }

    default:
      getUiAddon()?.dialogActions?.[action]?.();
  }
}
