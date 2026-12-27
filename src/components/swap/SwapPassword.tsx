import React, { memo, type TeactNode } from '../../lib/teact/teact';
import { getActions } from '../../global';

import { getDoesUsePinPad } from '../../util/biometrics';

import useHistoryBack from '../../hooks/useHistoryBack';
import useLang from '../../hooks/useLang';

import ModalHeader from '../ui/ModalHeader';
import PasswordForm from '../ui/PasswordForm';

interface OwnProps {
  isActive: boolean;
  isLoading?: boolean;
  needsBatch?: boolean;
  hasSticker?: boolean;
  error?: string;
  /**
   * The secret reads the swap may take besides the first. An EVM batch whose backend auth token is not cached reads the
   * secret three times: to build the token, to sign the batch, and to submit. A swap route takes that for each hop.
   */
  extraAuthUsages?: number;
  /** The lang key of the title, for what is confirmed here besides a swap */
  titleKey?: string;
  submitLabel?: string;
  children?: TeactNode;
  onAuthorize: (enclaveToken: string) => void;
  onBack: NoneToVoidFunction;
}

function SwapPassword({
  isActive,
  isLoading,
  needsBatch,
  hasSticker,
  error,
  extraAuthUsages = 2,
  titleKey,
  submitLabel,
  children,
  onAuthorize,
  onBack,
}: OwnProps) {
  const { cancelSwap, clearSwapError } = getActions();

  const lang = useLang();

  useHistoryBack({
    isActive,
    onBack,
  });

  return (
    <>
      {!getDoesUsePinPad() && <ModalHeader title={lang(titleKey ?? 'Confirm Swap')} onClose={cancelSwap} />}
      <PasswordForm
        isActive={isActive}
        isLoading={isLoading}
        error={error}
        operationType="swap"
        operationTitle={titleKey}
        submitLabel={submitLabel ?? lang('Swap')}
        cancelLabel={lang('Back')}
        hasSticker={hasSticker}
        footerNotice={needsBatch ? lang('$swap_batch_tx_duration_hint') : undefined}
        // Fewer reads are used than asked for, and the session is released when the flow ends
        extraAuthUsages={extraAuthUsages}
        onAuthorize={onAuthorize}
        onCancel={onBack}
        onUpdate={clearSwapError}
      >
        {children}
      </PasswordForm>
    </>
  );
}

export default memo(SwapPassword);
