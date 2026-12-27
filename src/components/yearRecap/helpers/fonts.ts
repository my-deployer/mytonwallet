import type { LangCode } from '../../../global/types';
import type { LangFn } from '../../../util/langProvider';
import type { GlassFonts } from '../glass/typesetter';

import { requestMeasure } from '../../../lib/fasterdom/fasterdom';
import { logDebugError } from '../../../util/logs';

/**
 * The languages whose letters are all in Google Sans, which the texts of the pages and the pictures are set in. The
 * others have the app's font instead, so that no word is set in two fonts.
 */
const GOOGLE_SANS_LANG_CODES = new Set<LangCode | undefined>(['en', 'de', 'es', 'it', 'ru', 'uk']);
/** The font of the balance on Home, which has no letters of some languages */
const NUMBER_FAMILY = 'Nunito, "Nunito Sans"';
const DIGITS = '0123456789';

/** The fonts of the recap, ready to be drawn with on a canvas */
export async function loadRecapFonts(lang: LangFn): Promise<GlassFonts> {
  const appFamily = await getAppFontFamily();
  const family = GOOGLE_SANS_LANG_CODES.has(lang.code) ? `"Google Sans", ${appFamily}` : appFamily;
  const fonts: GlassFonts = {
    number: { family: `${NUMBER_FAMILY}, ${appFamily}`, weight: 850, letterSpacing: -0.0135 },
    title: { family, weight: 700 },
    label: { family, weight: 600 },
    row: { family, weight: 400 },
    boldRow: { family, weight: 600 },
  };

  // The heading has the letters of the language, which a font can keep in files of their own
  const letters = lang('$year_recap_heading') + DIGITS;
  await Promise.all(Object.values(fonts).map(({ weight, family: ownFamily }) => (
    // The next font of the family stands in for one that fails to load
    document.fonts.load(`${weight} 1rem ${ownFamily}`, letters)
      .catch((err: unknown) => logDebugError('loadRecapFonts', err))
  )));

  return fonts;
}

function getAppFontFamily() {
  return new Promise<string>((resolve) => {
    requestMeasure(() => resolve(getComputedStyle(document.body).fontFamily));
  });
}
