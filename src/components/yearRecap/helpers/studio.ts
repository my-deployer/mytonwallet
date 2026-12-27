import type { GlassArtwork, GlassBoard } from '../glass/artwork';
import type { GlassFonts } from '../glass/typesetter';
import type { CreateArtwork } from './pages';

import { logDebugError } from '../../../util/logs';
import { GlassMoment } from '../glass/artwork';
import { GlassRenderer } from '../glass/renderer';
import { GlassTypesetter } from '../glass/typesetter';

interface StudioArtwork {
  artwork: Promise<GlassArtwork>;
  loading?: Promise<void>;
}

/**
 * Draws the artworks of one recap, on a canvas of its own and as pictures. It keeps all it has made until it is
 * destroyed.
 */
export class RecapStudio {
  readonly canvas = document.createElement('canvas');
  /** Runs when the device has taken away what the canvas is drawn with, or has given it back, all to be drawn again */
  onContextChange?: NoneToVoidFunction;
  private readonly typesetter: GlassTypesetter;
  private readonly artworks = new Map<CreateArtwork, StudioArtwork>();
  private renderer?: GlassRenderer;

  constructor(fonts: GlassFonts, isRtl: boolean) {
    this.typesetter = new GlassTypesetter(fonts, isRtl);
    this.renderer = this.createRenderer();
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  get canDraw() {
    return this.renderer !== undefined;
  }

  /** The device draws too slowly for an animation, so a page is better shown still */
  get isSlow() {
    return this.renderer?.isSlow ?? false;
  }

  destroy() {
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.renderer?.destroy();
    this.renderer = undefined;
    this.artworks.clear();
  }

  /** The artwork without what takes long to come or to make */
  getArtwork(createArtwork: CreateArtwork) {
    return this.getStudioArtwork(createArtwork).artwork;
  }

  getLoadedArtwork(createArtwork: CreateArtwork) {
    const studioArtwork = this.getStudioArtwork(createArtwork);
    studioArtwork.loading ??= studioArtwork.artwork.then((artwork) => artwork.load?.());

    return studioArtwork.loading.then(() => studioArtwork.artwork);
  }

  /** Draws the artwork on the canvas as it is at the `moment` */
  draw(artwork: GlassArtwork, moment: GlassMoment, board: GlassBoard, contentAlpha?: number) {
    this.renderer?.draw(artwork.createFrame(moment, board), board.getStage(contentAlpha));
  }

  createPicture(artwork: GlassArtwork, time: number, board: GlassBoard, width: number, height: number) {
    if (!this.renderer) throw new Error('No renderer');

    return this.renderer.createPicture(
      artwork.createFrame(new GlassMoment(time), board), board.getStage(), width, height,
    );
  }

  private getStudioArtwork(createArtwork: CreateArtwork) {
    let studioArtwork = this.artworks.get(createArtwork);
    if (!studioArtwork) {
      studioArtwork = { artwork: Promise.resolve(this.typesetter).then(createArtwork) };
      this.artworks.set(createArtwork, studioArtwork);
    }

    return studioArtwork;
  }

  private createRenderer() {
    try {
      return new GlassRenderer(this.canvas);
    } catch (err) {
      logDebugError('RecapStudio', err);
      return undefined;
    }
  }

  private readonly handleContextLost = (e: Event) => {
    // Without it, the browser does not give the context back
    e.preventDefault();
    this.renderer = undefined;
    this.onContextChange?.();
  };

  private readonly handleContextRestored = () => {
    this.renderer = this.createRenderer();
    this.onContextChange?.();
  };
}
