import React, { memo } from '../../lib/teact/teact';

import buildClassName from '../../util/buildClassName';

import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import { useStateRef } from '../../hooks/useStateRef';

import Button from '../ui/Button';
import Modal from '../ui/Modal';

import modalStyles from '../ui/Modal.module.scss';

/** A message to support or a log file that may reveal private information */
export interface AgentSupportSendWarning {
  kind: 'secretPhrase' | 'privateKey' | 'media' | 'shareLogs' | 'downloadLogs';
  onConfirm: NoneToVoidFunction;
}

const WARNING_TEXTS = {
  secretPhrase: {
    title: '$agent_support_secret_phrase_warning_title',
    text: '$agent_support_secret_phrase_warning',
    confirm: '$agent_support_send_anyway',
  },
  privateKey: {
    title: '$agent_support_private_key_warning_title',
    text: '$agent_support_private_key_warning',
    confirm: '$agent_support_send_anyway',
  },
  media: {
    title: '$agent_support_media_warning_title',
    text: '$agent_support_media_warning',
    confirm: 'Send',
  },
  shareLogs: {
    title: '$agent_support_logs_requested',
    text: '$agent_support_logs_explanation',
    confirm: '$agent_support_logs_share',
  },
  downloadLogs: {
    title: 'Export Logs',
    text: '$agent_support_logs_explanation',
    confirm: 'Download Logs',
  },
} as const;

interface OwnProps {
  warning?: AgentSupportSendWarning;
  onClose: NoneToVoidFunction;
}

/** Asks before a message goes to support with what may give the wallet away to whoever poses as support */
function AgentSupportSendWarningModal({ warning, onClose }: OwnProps) {
  const lang = useLang();
  const shownWarning = useCurrentOrPrev(warning);
  const texts = WARNING_TEXTS[shownWarning?.kind ?? 'media'];
  const isDestructive = shownWarning?.kind === 'secretPhrase' || shownWarning?.kind === 'privateKey';

  const pendingRef = useStateRef(warning);
  const handleClose = useLastCallback(() => {
    pendingRef.current = undefined;
    onClose();
  });
  const handleConfirm = useLastCallback(() => {
    const pending = pendingRef.current;
    handleClose();
    pending?.onConfirm();
  });

  return (
    <Modal
      isOpen={Boolean(warning)}
      isCompact
      title={lang(texts.title)}
      onClose={handleClose}
    >
      <p className={buildClassName(modalStyles.text, modalStyles.text_centered)}>
        {lang(texts.text)}
      </p>
      <div className={buildClassName(modalStyles.buttons, modalStyles.buttonsNoExtraSpace)}>
        <Button className={modalStyles.button} onClick={handleClose}>{lang('Cancel')}</Button>
        <Button isPrimary isDestructive={isDestructive} className={modalStyles.button} onClick={handleConfirm}>
          {lang(texts.confirm)}
        </Button>
      </div>
    </Modal>
  );
}

export default memo(AgentSupportSendWarningModal);
