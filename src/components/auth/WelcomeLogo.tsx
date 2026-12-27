import React, { memo } from '../../lib/teact/teact';

import { APP_NAME, IS_GRAMWALLET } from '../../config';
import buildClassName from '../../util/buildClassName';

import useFlag from '../../hooks/useFlag';
import useMediaTransition from '../../hooks/useMediaTransition';
import { CLOSE_DURATION } from '../../hooks/useShowTransition';
import useTimeout from '../../hooks/useTimeout';

import styles from './Auth.module.scss';

import logoWebpPath from '../../assets/logo.webp';
import gramwalletLogoPath from '../../assets/logoGramWallet.svg';

function WelcomeLogo() {
  const [isReady, markReady] = useFlag();
  const [isAnimated, markAnimated] = useFlag();
  const ref = useMediaTransition<HTMLImageElement>(isReady);

  useTimeout(markAnimated, isReady ? CLOSE_DURATION : undefined, [isReady]);

  return (
    <img
      ref={ref}
      src={IS_GRAMWALLET ? gramwalletLogoPath : logoWebpPath}
      alt={APP_NAME}
      className={buildClassName(styles.logo, isAnimated && styles.logoReadyToScale)}
      onLoad={markReady}
    />
  );
}

export default memo(WelcomeLogo);
