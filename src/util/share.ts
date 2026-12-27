// The file is about sending data using the OS social sharing UI

import { getActions } from '../global';

import { IS_TELEGRAM_APP } from '../config';
import { copyTextToClipboard } from './clipboard';
import { getTranslation } from './langProvider';
import { pause } from './schedulers';
import { IS_IOS, IS_TOUCH_ENV } from './windowEnvironment';

const DOWNLOAD_PAUSE = 200;

export async function shareUrl(url: string | undefined, title?: string, text?: string) {
  if (await tryNavigatorShare({ url, title, text })) {
    return;
  }

  await copyTextToClipboard(url ?? text ?? '');
  getActions().showToast({
    message: getTranslation(url ? 'Link Copied' : 'Message Copied'),
    icon: url ? 'icon-link' : 'icon-copy',
  });
}

export async function shareFile(name: string, content: string, mimeType: string) {
  await shareFiles([new File([content], name, { type: mimeType })]);
}

/**
 * Downloads the files where the OS has no sharing UI for them. Returns `false` if the user closed that UI without
 * choosing a destination, or if the files were given nowhere (see `getCanSaveSeveralFiles`).
 */
export async function shareFiles(files: File[], title?: string) {
  const result = await tryNavigatorShare({ files, title });
  if (result) return result === 'shared';

  // iOS saves a file by opening it, and lets a page open one window for a tap: the others would be blocked unnoticed
  if (IS_IOS && files.length > 1) return false;

  for (const [index, file] of files.entries()) {
    // Safari keeps only the last one of the downloads that start together
    if (index) await pause(DOWNLOAD_PAUSE);
    downloadFile(file);
  }

  return true;
}

/** The webview of a phone's Telegram gives the files to the sharing UI alone and downloads nothing */
export function getCanShareFiles(mimeType: string) {
  return !IS_TELEGRAM_APP || !IS_TOUCH_ENV || getHasSharingUi(mimeType);
}

/** iOS takes several files at once through its sharing UI alone, as it downloads none and opens one for a tap */
export function getCanSaveSeveralFiles(mimeType: string) {
  return !IS_IOS || getHasSharingUi(mimeType);
}

function getHasSharingUi(mimeType: string) {
  // Only the type matters, which the browser takes from the extension too
  const file = new File([], `file.${mimeType.split('/')[1]}`, { type: mimeType });

  return IS_TOUCH_ENV && Boolean(navigator.share) && Boolean(navigator.canShare?.({ files: [file] }));
}

function downloadFile(file: File) {
  const url = URL.createObjectURL(file);

  try {
    if (IS_IOS) {
      window.open(url, '_blank', 'noreferrer');
    } else {
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      link.click();
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Returns nothing if another sharing method should be tried. Throws in case of an unexpected error. */
async function tryNavigatorShare(data: ShareData): Promise<'shared' | 'cancelled' | undefined> {
  if (!IS_TOUCH_ENV || !navigator.share || (data.files && !navigator.canShare?.(data))) {
    return undefined;
  }

  try {
    await navigator.share(data);
    return 'shared';
  } catch (error) {
    // Occurs when the user closes the sharing UI without choosing a sharing destination
    if (error instanceof Error && error.name === 'AbortError') {
      return 'cancelled';
    }

    // Occurs when the sharing API is called not in response to a user gesture
    if (error instanceof Error && error.name === 'NotAllowedError') {
      return undefined;
    }

    throw error;
  }
}
