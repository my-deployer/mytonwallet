import type { GlassArtwork, GlassBoard } from '../glass/artwork';
import type { GlassFonts } from '../glass/typesetter';
import type { CreateArtwork } from './pages';

import { logDebugError } from '../../../util/logs';
import { pause } from '../../../util/schedulers';
import { IS_IOS, IS_SAFARI } from '../../../util/windowEnvironment';
import { GlassMoment } from '../glass/artwork';
import { createRehearsals, REHEARSAL_STAGE } from '../glass/rehearsal';
import { GlassRenderer } from '../glass/renderer';
import { GlassTypesetter } from '../glass/typesetter';
import { openWorkshop } from '../glass/workshop';
import WorkshopWorker from '../workshop.worker?worker';

interface StudioArtwork {
  artwork: Promise<GlassArtwork>;
  loading?: Promise<void>;
}

/** In milliseconds. After that, the user would rather see the stories come in jerks than wait for them. */
const LONGEST_WARM_UP = 1000;
const WARM_UP_STEP = 5;
/** Safari shows the page apart from what WebGL draws, so the window flies there whatever the device is busy with */
const IS_PAGE_APART = IS_IOS || IS_SAFARI;

/** Gets the worker that makes the artworks' parts ready before the first page needs it */
export function openRecapWorkshop() {
  openWorkshop(() => new WorkshopWorker());
}

/**
 * Draws the artworks of one recap, on a canvas of its own and as pictures. It keeps all it has made until it is
 * destroyed.
 */
export class RecapStudio {
  readonly canvas = document.createElement('canvas');
  readonly canHoldUpPage = !IS_PAGE_APART;
  /** Runs when the device has taken away what the canvas is drawn with, or has given it back, all to be drawn again */
  onContextChange?: NoneToVoidFunction;
  private readonly typesetter: Promise<GlassTypesetter>;
  private readonly artworks = new Map<CreateArtwork, StudioArtwork>();
  private renderer?: GlassRenderer;
  private warmingUp?: Promise<void>;
  /** When whoever opens the stories stops waiting for the first work, if they do already */
  private hurryBy?: number;
  /** The first work would wipe a page drawn before it off the canvas */
  private isRehearsing = false;

  constructor(fonts: Promise<GlassFonts>, isRtl: boolean) {
    this.typesetter = fonts.then((loadedFonts) => new GlassTypesetter(loadedFonts, isRtl));
    // The one who loads the fonts deals with the failure
    this.typesetter.catch(() => undefined);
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

  /** Whether it can draw without holding up the page. A device that cannot draw at all turns out by then. */
  getIsReady() {
    return !this.isRehearsing && this.prepare();
  }

  /** Waits until the device is done with all it has been sent, by the page as well, or until it is late */
  async finishWork(getIsLate: () => boolean) {
    const getIsDone = this.renderer?.markWork();
    while (this.renderer && !getIsDone!() && !getIsLate()) await pause(WARM_UP_STEP);
  }

  /**
   * Has the device get ready to draw, which would hold up the screen beside the window as it flies. Each piece of the
   * work comes after `waitForRest`, until someone calls it without one.
   */
  warmUp(waitForRest?: () => Promise<void> | undefined) {
    if (!waitForRest) this.hurryBy ??= performance.now() + LONGEST_WARM_UP;
    this.warmingUp ??= this.canHoldUpPage ? this.drawRehearsals(waitForRest) : Promise.resolve();

    return this.warmingUp;
  }

  /** Gives back the memory that the pages on the screen take */
  releaseCanvas() {
    this.renderer?.releaseCanvas();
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

  /** Draws the artwork on the canvas as it is at the `moment`, and tells whether the device could */
  draw(artwork: GlassArtwork, moment: GlassMoment, board: GlassBoard, contentAlpha?: number) {
    const { renderer } = this;
    if (!renderer) return false;

    return this.tryDrawing(() => renderer.draw(artwork.createFrame(moment, board), board.getStage(contentAlpha)));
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
      studioArtwork = { artwork: this.typesetter.then(createArtwork) };
      this.artworks.set(createArtwork, studioArtwork);
    }

    return studioArtwork;
  }

  private async drawRehearsals(waitForRest?: () => Promise<void> | undefined) {
    const { renderer } = this;
    if (!renderer) return;

    let deadline = performance.now() + LONGEST_WARM_UP;
    // The device can take the renderer away, and the one it gives back has a warm-up of its own
    const getIsLate = () => (
      this.renderer !== renderer || performance.now() >= Math.min(deadline, this.hurryBy ?? Infinity)
    );
    this.isRehearsing = true;
    while (!renderer.getIsReady() && !getIsLate()) await pause(WARM_UP_STEP);

    for (const [i, frame] of [undefined, ...createRehearsals()].entries()) {
      if (i) await this.finishWork(getIsLate);
      if (waitForRest) {
        await waitForRest();
        deadline = performance.now() + LONGEST_WARM_UP;
      }
      if (getIsLate() || !this.prepare()) break;
      if (frame && !this.tryDrawing(() => renderer.draw(frame, REHEARSAL_STAGE))) break;
    }
    if (this.renderer !== renderer) return;

    this.isRehearsing = false;
    await this.finishWork(getIsLate);
  }

  private prepare() {
    return Boolean(this.renderer?.getIsReady()) && this.tryDrawing(() => this.renderer!.prepare());
  }

  /** A device that fails to draw is done with, and the pages show without their pictures */
  private tryDrawing(work: NoneToVoidFunction) {
    try {
      work();
      return true;
    } catch (err) {
      logDebugError('RecapStudio', err);
      this.renderer = undefined;
      this.onContextChange?.();
      return false;
    }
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
    this.warmingUp = undefined;
    this.hurryBy = undefined;
    this.isRehearsing = false;
    this.onContextChange?.();
  };
}
