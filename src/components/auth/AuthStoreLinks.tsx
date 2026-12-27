import React, { memo } from '../../lib/teact/teact';

import { APP_INSTALL_URL, APP_STORE_URL, GOOGLE_PLAY_URL } from '../../config';
import buildClassName from '../../util/buildClassName';
import { IS_ANDROID, IS_IOS } from '../../util/windowEnvironment';

import useLang from '../../hooks/useLang';

import styles from './AuthStoreLinks.module.scss';

import appleIcon from '../../assets/gramwalletWelcome/apple.svg';
import googlePlayIcon from '../../assets/gramwalletWelcome/googlePlay.svg';
import qrIcon from '../../assets/gramwalletWelcome/qr.svg';

interface OwnProps {
  className?: string;
}

function AuthStoreLinks({ className }: OwnProps) {
  const lang = useLang();
  const isMobile = IS_IOS || IS_ANDROID;
  const downloadSource = isMobile ? 'mobile_web' : 'desktop_app';

  return (
    <div className={buildClassName(styles.root, className)}>
      {!IS_ANDROID && (
        <a
          href={`${APP_STORE_URL}?utm_source=${downloadSource}`}
          target="_blank"
          rel="noopener noreferrer"
          className={buildClassName(styles.store, styles.apple,
            isMobile && styles.mobileStore)}
          aria-label="App Store"
        >
          <span className={styles.storeIcon}>
            <span className={styles.appleIcon} style={`mask-image: url("${appleIcon}");`} aria-hidden />
          </span>
          <span className={buildClassName(styles.storeLabel, styles.appleLabel,
            isMobile && styles.mobileStoreLabel)}
          >
            App Store
          </span>
        </a>
      )}
      {!IS_IOS && (
        <a
          href={`${GOOGLE_PLAY_URL}?utm_source=${downloadSource}`}
          target="_blank"
          rel="noopener noreferrer"
          className={buildClassName(styles.store, styles.googlePlay,
            isMobile && styles.mobileStore)}
          aria-label="Google Play"
        >
          <span className={styles.storeIcon}><img src={googlePlayIcon} alt="" /></span>
          <span className={buildClassName(styles.storeLabel, styles.googlePlayLabel,
            isMobile && styles.mobileStoreLabel)}
          >
            Google Play
          </span>
        </a>
      )}
      {!isMobile && (
        <a
          href={`${APP_INSTALL_URL}?utm_source=${downloadSource}`}
          target="_blank"
          rel="noopener noreferrer"
          className={buildClassName(styles.store, styles.qrButton)}
          aria-label={lang('Scan QR')}
        >
          <span className={styles.qrIcon} style={`mask-image: url("${qrIcon}");`} aria-hidden />
        </a>
      )}
    </div>
  );
}

export default memo(AuthStoreLinks);
