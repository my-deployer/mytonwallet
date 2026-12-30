import React, { memo, useRef } from '../lib/teact/teact';

import { APP_INSTALL_URL, APP_NAME, THEME_DEFAULT } from '../config';
import buildClassName from '../util/buildClassName';
import { getDeeplinkFromLocation } from '../util/deeplink';
import { USER_AGENT_LANG_CODE } from '../util/windowEnvironment';

import { useLangForCode } from '../hooks/useLang';

import WelcomeLogo from './auth/WelcomeLogo';
import { WelcomeParticlesView } from './auth/WelcomeParticles';

import authStyles from './auth/Auth.module.scss';
import styles from './ExplorerInstall.module.scss';
import buttonStyles from './ui/Button.module.scss';

function ExplorerInstall() {
  const lang = useLangForCode(USER_AGENT_LANG_CODE);
  const interactionRef = useRef<HTMLDivElement>();

  return (
    <main
      className={buildClassName(authStyles.container, 'custom-scroll')}
      lang={lang.code}
      dir={lang.isRtl ? 'rtl' : 'ltr'}
    >
      <div className={buildClassName(authStyles.logoContainer, styles.hero)} aria-hidden>
        <WelcomeParticlesView
          isActive
          interactionRef={interactionRef}
          theme={THEME_DEFAULT}
          shouldSkipAnimation={false}
          className={authStyles.logoParticles}
        />
        <div ref={interactionRef} className={authStyles.logoInteraction}>
          <WelcomeLogo />
        </div>
      </div>
      <h1 className={buildClassName(authStyles.appName, 'brand-font')}>{APP_NAME}</h1>
      <p className={styles.description}>{lang('$operation_live_activity_open_app')}</p>
      <a
        className={buildClassName(buttonStyles.button, buttonStyles.primary, authStyles.btn)}
        href={APP_INSTALL_URL}
        target="_blank"
        rel="noopener noreferrer"
      >
        {lang('Install App')}
      </a>
      <a className={styles.open} href={getDeeplinkFromLocation()}>
        {lang('Open in %app_name%', { app_name: APP_NAME })}
      </a>
    </main>
  );
}

export default memo(ExplorerInstall);
