import type { GlassFonts } from '../glass/typesetter';
import type { RecapPage } from './pages';
import type { RecapStudio } from './studio';

import { drawRecapPicture } from './drawRecapPicture';

jest.mock('./pictures', () => ({ loadAppLogo: () => Promise.resolve() }));

describe('drawRecapPicture', () => {
  it('draws nothing for a window to share that is gone once the picture has loaded', async () => {
    Object.assign(document, { fonts: { load: () => Promise.resolve([]) } });
    const createPicture = jest.fn();
    const studio = {
      getArtwork: () => Promise.resolve({}),
      getLoadedArtwork: () => Promise.resolve({}),
      createPicture,
    } as unknown as RecapStudio;

    const picture = await drawRecapPicture({} as RecapPage, studio, {} as GlassFonts, false, () => true);

    expect(picture).toBeUndefined();
    expect(createPicture).not.toHaveBeenCalled();
  });
});
