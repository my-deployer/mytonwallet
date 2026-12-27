import React, { memo, useRef, useState } from '../../lib/teact/teact';

import { errorCodeToMessage, getWalletSaveErrorMessage } from '../../global/helpers/errors';
import buildClassName from '../../util/buildClassName';
import { findSavedWallet, openSavedWallet } from '../../util/electronWalletCopies';
import { logDebugError } from '../../util/logs';

import useAsync from '../../hooks/useAsync';
import useCurrentOrPrev from '../../hooks/useCurrentOrPrev';
import useFlag from '../../hooks/useFlag';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import useShowTransition from '../../hooks/useShowTransition';

import Button from '../ui/Button';

import authStyles from '../auth/Auth.module.scss';
import styles from './OpenSavedWallets.module.scss';

interface OwnProps {
  className?: string;
}

function OpenSavedWallets({ className }: OwnProps) {
  const lang = useLang();
  const { result: hasSavedWallet } = useAsync(findSavedWallet, [], false);
  const isOpeningRef = useRef(false);
  const [isOpening, markOpening, unmarkOpening] = useFlag();
  const [error, setError] = useState<string>();
  const { ref, shouldRender } = useShowTransition({ isOpen: hasSavedWallet, withShouldRender: true });
  const renderedError = useCurrentOrPrev(error, true);

  const { ref: errorRef, shouldRender: shouldRenderError } = useShowTransition<HTMLParagraphElement>({
    isOpen: Boolean(error),
    withShouldRender: true,
  });

  const handleClick = useLastCallback(async () => {
    if (isOpeningRef.current) return;

    isOpeningRef.current = true;
    markOpening();
    setError(undefined);

    try {
      await openSavedWallet();
    } catch (err) {
      logDebugError('Electron: could not open the saved wallet', err);
      setError(getWalletSaveErrorMessage(err));
      isOpeningRef.current = false;
      unmarkOpening();
    }
  });

  if (!shouldRender) return undefined;

  return (
    <div ref={ref} className={styles.root}>
      <Button isText className={className} isLoading={isOpening} onClick={handleClick}>
        {lang('Open Saved Wallets')}
      </Button>
      {shouldRenderError && (
        <p ref={errorRef} role="alert" className={buildClassName(authStyles.error, styles.error)}>
          {lang(errorCodeToMessage(renderedError))}
        </p>
      )}
    </div>
  );
}

export default memo(OpenSavedWallets);
