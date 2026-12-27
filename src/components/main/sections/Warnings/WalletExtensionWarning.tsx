import React, { memo } from '../../../../lib/teact/teact';
import { withGlobal } from '../../../../global';

import type { ApiTonExtensionState } from '../../../../api/types';

import { APP_NAME } from '../../../../config';
import { getHelpCenterUrl } from '../../../../global/helpers/getHelpCenterUrl';
import { selectCurrentAccount } from '../../../../global/selectors';
import buildClassName from '../../../../util/buildClassName';

import { useDeviceScreen } from '../../../../hooks/useDeviceScreen';
import useLang from '../../../../hooks/useLang';

import styles from './Warnings.module.scss';

type StateProps = { extensionState?: ApiTonExtensionState };

function WalletExtensionWarning({ extensionState }: StateProps) {
  const lang = useLang();
  const { isLandscape } = useDeviceScreen();
  if (!extensionState?.hasUnknownExtension) return undefined;
  const isSignatureDisabled = !extensionState.isSignatureAllowed;
  const textKey = isSignatureDisabled
    ? '$wallet_extension_signature_disabled_warning_text'
    : '$wallet_extension_warning_text';
  const helpCenterLink = getHelpCenterUrl(lang.code, 'seedScam');
  return (
    <div className={buildClassName(styles.wrapper, styles.wrapperStatic, isLandscape && styles.wrapper_landscape)}>
      {lang(isSignatureDisabled ? 'Potential Scam Wallet' : 'Unknown Extension Connected')}
      <p className={styles.text}>
        {lang(textKey, {
          app_name: APP_NAME,
          extension_warning_link: (
            <span className={styles.linkContainer}>
              <i className={buildClassName(styles.link, 'icon-chevron-right')} aria-hidden />
              <a href={helpCenterLink} className={styles.link} target="_blank" rel="noreferrer">
                {lang('Learn more')}
              </a>
            </span>
          ),
        })}
      </p>
    </div>
  );
}

export default memo(withGlobal((global): StateProps => ({
  extensionState: selectCurrentAccount(global)?.byChain.ton?.extensionState,
}))(WalletExtensionWarning));
