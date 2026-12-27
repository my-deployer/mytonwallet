import React, { memo } from '../../lib/teact/teact';

import { IS_GRAMWALLET } from '../../config';

import useLang from '../../hooks/useLang';

import Image from '../ui/Image';

import styles from './AppLocked.module.scss';

import logoWebpPath from '../../assets/logo.webp';
import gramwalletLogoPath from '../../assets/logoGramWallet.svg';

function Logo() {
  const lang = useLang();

  const logoPath = IS_GRAMWALLET ? gramwalletLogoPath : logoWebpPath;

  return (
    <div className={styles.logo}>
      <Image className={styles.logo} imageClassName={styles.logo} url={logoPath} alt={lang('Logo')} />
    </div>
  );
}

export default memo(Logo);
