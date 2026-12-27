import type { TeactNode } from '../lib/teact/teact';
import React, { useRef } from '../lib/teact/teact';

import type { StorageEngineCheck } from '../util/storageEngineGuard';

import {
  APP_INSTALL_URL, APP_NAME, SUPPORT_URL, THEME_DEFAULT,
} from '../config';
import { exportLogs } from '../global/helpers/logsExport';
import buildClassName from '../util/buildClassName';

import useFlag from '../hooks/useFlag';
import useLastCallback from '../hooks/useLastCallback';

import WelcomeLogo from './auth/WelcomeLogo';
import { WelcomeParticlesView } from './auth/WelcomeParticles';
import ElectronHeader from './electron/ElectronHeader';
import Button from './ui/Button';

import authStyles from './auth/Auth.module.scss';
import styles from './StorageGuardScreen.module.scss';

export interface StorageGuardContent {
  title: string;
  sentences: string[];
}

type OwnProps =
  | { reason: Exclude<StorageEngineCheck, 'passed'> | 'walletStorageUnavailable' | 'siteUnavailable' }
  | { content: StorageGuardContent; children: TeactNode };

const CONTENT = {
  newerEngine: {
    title: `Time to update ${APP_NAME}`,
    sentences: ['A newer version was\u00A0used on this computer.', 'Install the latest one to open your wallets.'],
    action: 'Get the Latest Version',
  },
  notLoaded: {
    title: `Couldn't start ${APP_NAME}`,
    sentences: ['Part of the app didn\'t load.', 'Check your connection and try again.'],
    action: 'Try Again',
  },
  walletStorageUnavailable: {
    title: 'Couldn\'t open your wallets',
    sentences: [
      'The wallet file is in use or can\'t be read right now.',
      'Close other apps that may be using it and try again.',
    ],
    action: 'Try Again',
  },
  siteUnavailable: {
    title: 'No connection',
    sentences: [`${APP_NAME} needs the internet to open.`, 'Check your connection and try again.'],
    action: 'Try Again',
  },
};

// Shown in place of the app, with no language pack loaded, so the text is English only
function StorageGuardScreen(props: OwnProps) {
  const reason = 'reason' in props ? props.reason : undefined;
  const content = 'reason' in props ? CONTENT[props.reason] : props.content;
  const interactionRef = useRef<HTMLDivElement>();
  const [isExportingLogs, markExportingLogs, unmarkExportingLogs] = useFlag();

  const handleActionClick = useLastCallback(() => {
    if (reason === 'newerEngine') {
      window.open(APP_INSTALL_URL, '_blank', 'noopener');
    } else {
      window.location.reload();
    }
  });

  const handleSupportClick = useLastCallback(() => {
    window.open(SUPPORT_URL, '_blank', 'noopener');
  });

  const handleLogsClick = useLastCallback(async () => {
    markExportingLogs();

    try {
      await exportLogs({});
    } finally {
      unmarkExportingLogs();
    }
  });

  return (
    <>
      <ElectronHeader withTitle />

      <div lang="en" dir="ltr" className={buildClassName(authStyles.container, styles.container, 'custom-scroll')}>
        <div ref={interactionRef} className={styles.stage}>
          <div className={buildClassName(authStyles.logoContainer, styles.hero)}>
            <WelcomeParticlesView
              isActive
              interactionRef={interactionRef}
              theme={THEME_DEFAULT}
              shouldSkipAnimation={false}
              className={buildClassName(authStyles.logoParticles, styles.particles)}
            />
            <div className={authStyles.logoInteraction}>
              <WelcomeLogo />
            </div>
          </div>

          <h1 className={buildClassName(authStyles.appName, styles.title, 'brand-font')}>{content.title}</h1>

          <p className={styles.description}>
            {content.sentences.map((sentence) => (
              <span key={sentence} className={styles.sentence}>{sentence}</span>
            ))}
          </p>

          {'reason' in props ? (
            <div className={buildClassName(authStyles.buttons, styles.buttons)}>
              <Button isPrimary className={authStyles.btn} onClick={handleActionClick}>
                {CONTENT[props.reason].action}
              </Button>
              <Button
                isText
                className={buildClassName(authStyles.btn, authStyles.btn_text)}
                onClick={handleSupportClick}
              >
                Contact Support
              </Button>
            </div>
          ) : props.children}
        </div>

        <button type="button" className={styles.logsButton} disabled={isExportingLogs} onClick={handleLogsClick}>
          <i className="icon-download-filled" aria-hidden />
          Export Logs
        </button>
      </div>
    </>
  );
}

export default StorageGuardScreen;
