import { APP_COMMIT_HASH } from '../config';
import { getServedCommit } from './getAppReloadReason';

const APP_BUILD_INFO_URL = 'build.txt';

export async function fetchAppBuildInfo() {
  const response = await fetch(`${APP_BUILD_INFO_URL}?${Date.now()}`);

  return response.text();
}

/**
 * Tells whether the host answers with the running build, so that its lazy chunks can load. A chunk that nobody has asked
 * for is better not loaded otherwise: its failure brings up the reload prompt, and Chromium keeps it for the lifetime of
 * the page.
 */
export async function getIsRunningBuildServed() {
  try {
    const servedCommit = getServedCommit(await fetchAppBuildInfo());

    return servedCommit !== undefined && servedCommit === APP_COMMIT_HASH;
  } catch {
    return false;
  }
}
