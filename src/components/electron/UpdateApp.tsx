import React, {
  memo, useEffect, useRef, useSignal, useState,
} from '../../lib/teact/teact';
import { withGlobal } from '../../global';

import type { AppReloadReason } from '../../global/types';
import { ElectronEvent } from '../../electron/types';

import { APP_NAME, PRODUCTION_URL } from '../../config';
import buildClassName from '../../util/buildClassName';

import useDerivedState from '../../hooks/useDerivedState';
import useLang from '../../hooks/useLang';
import useLastCallback from '../../hooks/useLastCallback';
import usePrevDuringAnimation from '../../hooks/usePrevDuringAnimation';
import useShowTransition from '../../hooks/useShowTransition';

import Spinner from '../ui/Spinner';

import styles from './UpdateApp.module.scss';

type StateProps = {
  isAppUpdateAvailable?: boolean;
  appReloadReason?: AppReloadReason;
};

const FADE_DURATION = 150;

function UpdateApp({ isAppUpdateAvailable, appReloadReason }: StateProps) {
  const lang = useLang();

  const [isElectronUpdateDownloaded, setIsElectronUpdateDownloaded] = useState(false);
  const [isElectronAutoUpdateEnabled, setIsElectronAutoUpdateEnabled] = useState(false);

  // Read the pending operation synchronously to block a second click before Teact renders
  const [getPendingUpdate, setPendingUpdate] = useSignal<'reload' | 'install' | undefined>();
  const pendingUpdate = useDerivedState(getPendingUpdate);
  const isUpdating = Boolean(pendingUpdate);
  const shouldRenderSpinner = Boolean(usePrevDuringAnimation(pendingUpdate, FADE_DURATION));

  const progressRef = useRef<HTMLDivElement>();
  useEffect(() => {
    if (pendingUpdate !== 'reload') return undefined;

    let isWaiting = true;

    function stopWaiting() {
      isWaiting = false;
      document.removeEventListener('visibilitychange', reload);
    }

    function reload() {
      if (!isWaiting) return;

      stopWaiting();

      try {
        window.location.reload();
      } catch {
        setPendingUpdate(undefined);
      }
    }

    const fade = progressRef.current?.getAnimations?.()[0];
    if (!fade || document.hidden) {
      reload();
      return undefined;
    }

    document.addEventListener('visibilitychange', reload);
    void fade.finished.then(reload, reload);

    return stopWaiting;
  }, [pendingUpdate, setPendingUpdate]);

  useEffect(() => {
    const removeUpdateErrorListener = window.electron?.on?.(ElectronEvent.UPDATE_ERROR, () => {
      setIsElectronUpdateDownloaded(false);

      if (getPendingUpdate() === 'install') {
        setPendingUpdate(undefined);
      }
    });
    const removeUpdateDownloadedListener = window.electron?.on?.(ElectronEvent.UPDATE_DOWNLOADED, () => {
      setIsElectronUpdateDownloaded(true);
    });

    void window.electron?.getIsAutoUpdateEnabled?.().then(setIsElectronAutoUpdateEnabled);

    return () => {
      removeUpdateErrorListener?.();
      removeUpdateDownloadedListener?.();
    };
  }, [getPendingUpdate, setPendingUpdate]);

  const handleClick = useLastCallback(async () => {
    if (getPendingUpdate()) {
      return;
    }

    // Lost chunks require a reload even with auto-update disabled. Installing a package also relaunches the app.
    const shouldReload = !isElectronUpdateDownloaded
      && (appReloadReason || (isElectronAutoUpdateEnabled && isAppUpdateAvailable));

    if (shouldReload) {
      setPendingUpdate('reload');
    } else if (!isElectronAutoUpdateEnabled || !window.electron?.installUpdate) {
      window.open(`${PRODUCTION_URL}/get`, '_blank', 'noopener');
    } else if (isElectronUpdateDownloaded) {
      setPendingUpdate('install');

      try {
        await window.electron.installUpdate();
      } catch {
        setPendingUpdate(undefined);
      }
    }
  });

  const { ref, shouldRender } = useShowTransition({
    isOpen: Boolean(isElectronUpdateDownloaded || isAppUpdateAvailable || appReloadReason),
    withShouldRender: true,
  });

  const isReloadOnly = appReloadReason === 'chunkLoadFailed' && !isElectronUpdateDownloaded && !isAppUpdateAvailable;

  if (!shouldRender) {
    return null; // eslint-disable-line no-null/no-null
  }

  return (
    <div
      ref={ref}
      className={buildClassName(
        styles.container,
        isUpdating && styles.installing,
      )}
      aria-busy={isUpdating}
      onClick={handleClick}
    >
      <div className={styles.text} aria-hidden={isUpdating}>
        <div className={styles.iconWrapper}>
          <i className={buildClassName('icon-update', styles.icon)} />
        </div>
        {isReloadOnly ? lang('Reload App') : lang('Update %app_name%', { app_name: APP_NAME })}
      </div>
      <div ref={progressRef} className={styles.text} aria-hidden={!isUpdating}>
        {shouldRenderSpinner ? <Spinner className={styles.spinner} /> : <div className={styles.spinner} />}
        {lang('Updating')}
      </div>
    </div>
  );
}

export default memo(withGlobal((global): StateProps => {
  const { isAppUpdateAvailable, appReloadReason } = global;

  return { isAppUpdateAvailable, appReloadReason };
})(UpdateApp));
