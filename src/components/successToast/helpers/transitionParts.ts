import type { SuccessToastTone } from '../../../global/types';

import { requestMutation } from '../../../lib/fasterdom/fasterdom';
import { IS_ELECTRON, IS_MAC_OS, IS_WINDOWS } from '../../../util/windowEnvironment';
import { getToneColors, getWaveDistance, getWaveStates } from './edgeLight';
import {
  CANVAS_STAND_IN_CLASS, PASSWORD_ENTRY_ATTRIBUTE, SPIN_CARD_CLASS, SPIN_COIN_CLASS,
} from './spinClasses';

// Milliseconds from the start of the transition
export const WAVE_START = 350;
export const WAVE_DURATION = 1300;
// `SWEEP_WIDTH` and `SWEEP_HEIGHT` are shares of the cover size
const SWEEP_WIDTH = 3;
const SWEEP_HEIGHT = 0.9;
const SWEEP_ALPHA = 0.08;
const SWEEP_FALLOFF = 4;
const SWEEP_STOPS = 10;
const SPIN_END = WAVE_START + WAVE_DURATION - 20;
const SPIN_WAVE_STEP = 100;
const SPIN_EASING = 'cubic-bezier(0.45, 0, 0.25, 1)';
const SPIN_COIN_TURNS = 3;
const SPIN_CARD_TURNS = 1;
const SPIN_PERSPECTIVE = '10rem';
// An asset standing apart spins with a thickness, in hundredths of its width: a coin as the wallet logo's coin, and an
// NFT thinner, as a card
const COIN_THICKNESS = 14;
const CARD_THICKNESS = 6;
const SOLID_EDGE_LAYERS = 16;
const SOLID_EDGE_BRIGHTNESS = 0.62;
// The rim each copy keeps of the picture, in hundredths of its width, so the asset seen edge on shows its edge, not a
// line through its picture
const SOLID_EDGE_RIM = 7.5;
// The asset comes back a moment before the flat ones end, so the stills that fly into the toast take it
const SOLID_EARLY_END = 40;
const MAC_WINDOW_CORNER_RADIUS = 10;
const WINDOWS_WINDOW_CORNER_RADIUS = 8;

export function cloneHeader(header: HTMLElement) {
  const clone = cloneWithoutIds(header);
  clone.style.margin = '0';

  return clone;
}

/** An entry in a slide moved out of the dialog's frame does not count */
export function getIsPasswordScreen(dialog: HTMLElement, frameRect: DOMRect) {
  return Array.from(dialog.querySelectorAll(`[${PASSWORD_ENTRY_ATTRIBUTE}]`)).some((entry) => {
    const rect = entry.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.left < frameRect.right && rect.right > frameRect.left;
  });
}

export function cloneScreenParts(
  dialog: HTMLElement, header: HTMLElement, frameRect: DOMRect, headerRect: DOMRect, dialogStyle: CSSStyleDeclaration,
) {
  const headerBottom = Math.min(Math.max(headerRect.bottom, frameRect.top), frameRect.bottom) - frameRect.top;
  const makePart = (clipPath: string) => cloneScreenWithoutHeader(dialog, header, frameRect, dialogStyle, clipPath);

  return {
    elements: [
      makePart(`inset(0 0 ${frameRect.height - headerBottom}px 0)`),
      makePart(`inset(${headerBottom}px 0 0 0)`),
    ],
    pinpadHeight: frameRect.height - headerBottom,
  };
}

export function cloneScreenWithoutHeader(
  dialog: HTMLElement, header: HTMLElement, frameRect: DOMRect, dialogStyle: CSSStyleDeclaration, clipPath?: string,
) {
  const copy = cloneScreen(dialog, frameRect, dialogStyle, clipPath);
  const hiddenHeader = getChildPath(dialog, header)
    ?.reduce<Element | undefined>((element, index) => element?.children[index], copy);
  if (hiddenHeader instanceof HTMLElement) hiddenHeader.style.visibility = 'hidden';

  return copy;
}

export function cloneScreen(
  dialog: HTMLElement, frameRect: DOMRect, dialogStyle: CSSStyleDeclaration, clipPath = 'none',
) {
  const copy = cloneWithoutIds(dialog);
  Object.assign(copy.style, {
    position: 'fixed',
    left: `${frameRect.left}px`,
    top: `${frameRect.top}px`,
    width: `${frameRect.width}px`,
    height: `${frameRect.height}px`,
    maxWidth: 'none',
    maxHeight: 'none',
    margin: '0',
    transform: 'none',
    opacity: '1',
    transition: 'none',
    animation: 'none',
    boxShadow: 'none',
    pointerEvents: 'none',
    overflow: 'hidden',
    backgroundColor: dialogStyle.backgroundColor,
    borderRadius: dialogStyle.borderRadius,
    clipPath,
  });

  return copy;
}

function getChildPath(root: HTMLElement, element: HTMLElement) {
  const path: number[] = [];
  for (let current: Element = element; current !== root; current = current.parentElement!) {
    if (!current.parentElement) return undefined;
    path.unshift(Array.prototype.indexOf.call(current.parentElement.children, current));
  }

  return path;
}

function cloneWithoutIds(source: HTMLElement) {
  const clone = source.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[id], [data-testid]').forEach((element) => {
    element.removeAttribute('id');
    element.removeAttribute('data-testid');
  });

  // The copy shows one dot per typed character but never holds the typed password
  const inputs = source.querySelectorAll('input');
  clone.querySelectorAll('input').forEach((input, index) => {
    const original = inputs[index];
    input.removeAttribute('value');
    input.removeAttribute('name');
    input.setAttribute('autocomplete', 'off');
    if (original.type === 'password' || original.closest(`[${PASSWORD_ENTRY_ATTRIBUTE}]`)) {
      input.type = 'password';
      input.value = '•'.repeat(original.value.length);
    }
  });

  copyCanvases(source, clone);

  return clone;
}

/**
 * `cloneNode` copies a canvas without its picture, so each copy is drawn again. A WebGL canvas keeps no picture between
 * frames, so its stand-in image shows instead.
 */
export function copyCanvases(source: Element, clone: Element) {
  const canvases = source.querySelectorAll('canvas');
  clone.querySelectorAll('canvas').forEach((canvas, index) => {
    const standIn = canvas.parentElement?.querySelector<HTMLElement>(`:scope > .${CANVAS_STAND_IN_CLASS}`);
    if (standIn) {
      standIn.style.opacity = '1';
      canvas.style.visibility = 'hidden';
      return;
    }

    const original = canvases[index];
    if (original.width && original.height) canvas.getContext('2d')?.drawImage(original, 0, 0);
  });
}

export function buildInsetClip(rect: DOMRect, windowRect: DOMRect, radii: number[]) {
  const [topLeft, topRight, bottomRight, bottomLeft] = radii;

  return `inset(${rect.top}px ${windowRect.width - rect.right}px ${windowRect.height - rect.bottom}px ${rect.left}px `
    + `round ${topLeft}px ${topRight}px ${bottomRight}px ${bottomLeft}px)`;
}

export function getWindowCornerRadius() {
  if (!IS_ELECTRON) return 0;

  return IS_MAC_OS ? MAC_WINDOW_CORNER_RADIUS : IS_WINDOWS ? WINDOWS_WINDOW_CORNER_RADIUS : 0;
}

/**
 * The band is as wide as the cover, and its gradient is sized as if the band were `SWEEP_WIDTH` covers wide, so only
 * the visible part is drawn. The band leaves the document once the animations end.
 */
export function runSweep(sweep: HTMLElement, coverRect: DOMRect, tone: SuccessToastTone) {
  const [first] = getToneColors(tone);
  const band = document.createElement('div');
  const gradientWidth = coverRect.width * SWEEP_WIDTH;
  const bandHeight = coverRect.height * SWEEP_HEIGHT;
  const stops = Array.from({ length: SWEEP_STOPS + 1 }, (_, index) => {
    const stop = index / SWEEP_STOPS;
    const alpha = Math.round(SWEEP_ALPHA * Math.exp(-SWEEP_FALLOFF * stop * stop) * 255).toString(16).padStart(2, '0');
    return `${first}${alpha} ${stop * 100}%`;
  });
  Object.assign(sweep.style, {
    left: `${coverRect.left}px`,
    top: `${coverRect.top}px`,
    width: `${coverRect.width}px`,
    height: `${coverRect.height}px`,
  });
  Object.assign(band.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: `${coverRect.width}px`,
    height: `${bandHeight}px`,
    opacity: '0',
    background: `radial-gradient(${gradientWidth / 2}px ${bandHeight / 2}px at 50% 50%, ${stops.join(', ')})`,
    willChange: 'transform, opacity',
  });
  sweep.replaceChildren(band);

  const states = getWaveStates();
  const timing: KeyframeAnimationOptions = { duration: WAVE_DURATION, delay: WAVE_START, fill: 'both' };
  const animations = [
    band.animate(states.map(({ share }) => {
      const center = Math.min(Math.max(getWaveDistance(share, coverRect.width, coverRect.height), 0), coverRect.height);
      return { transform: `translateY(${center - bandHeight / 2}px)` };
    }), timing),
    band.animate(states.map(({ strength }) => ({ opacity: strength })), timing),
  ];
  Promise.all(animations.map((animation) => animation.finished)).then(() => {
    requestMutation(() => band.remove());
  }, () => undefined);

  return animations;
}

export interface SolidShape {
  /** In hundredths of the asset's width */
  thickness: number;
  /** The corner radius as a share of the width, half for a round asset */
  cornerShare: number;
  /** One of a row of overlapping assets keeps its ring on its faces, as the row shows it */
  isRinged?: boolean;
}

/**
 * The shapes of the header's spinning assets that spin with a thickness, each square and all it shows copyable, as a
 * picture is. Overlapping ones each spin in their own place, the later over the earlier however they turn, as the row
 * lies.
 */
export function getSolidShapes(header: HTMLElement) {
  if (!getIsSolidSupported()) return [];

  const assets = getSpinningAssets(header);
  const rects = assets.map((asset) => asset.getBoundingClientRect());

  return assets.map((asset, index): SolidShape | undefined => {
    const rect = rects[index];
    if (!rect.width || Math.abs(rect.width - rect.height) > 1 || !getIsCopyable(asset)) return undefined;

    return {
      thickness: asset.classList.contains(SPIN_COIN_CLASS) ? COIN_THICKNESS : CARD_THICKNESS,
      cornerShare: getCornerShare(asset, rect.width),
      isRinged: rects.some((other, otherIndex) => otherIndex !== index && getDoRectsOverlap(other, rect)),
    };
  });
}

/** `shapes`, as `getSolidShapes` tells them for the header this one is copied from, spin with a thickness */
export function spinAssets(header: HTMLElement, shapes: (SolidShape | undefined)[] = []) {
  return getSpinningAssets(header).map((asset, index) => {
    const turns = asset.classList.contains(SPIN_COIN_CLASS) ? SPIN_COIN_TURNS : SPIN_CARD_TURNS;
    const delay = index * SPIN_WAVE_STEP;
    const keyframes = [{ rotate: 'y 0deg' }, { rotate: `y ${turns * 360}deg` }];
    const duration = Math.max(SPIN_END - delay, 0);
    const shape = shapes[index];
    if (shape) {
      const solidDuration = Math.max(duration - SOLID_EARLY_END, 0);
      return spinSolidAsset(asset, shape, keyframes, { duration: solidDuration, delay, easing: SPIN_EASING });
    }

    if (asset.parentElement) asset.parentElement.style.perspective = SPIN_PERSPECTIVE;
    return asset.animate(keyframes, { duration, delay, easing: SPIN_EASING });
  });
}

let isSolidSupported: boolean | undefined;

// The copies stand at their depths only where the stand measures them in its own width and each takes its own
// transform; elsewhere the assets spin flat
function getIsSolidSupported() {
  isSolidSupported ??= typeof CSS !== 'undefined'
    && CSS.supports('container-type', 'size')
    && CSS.supports('width', '1cqw')
    && CSS.supports('translate', '0 0 1px')
    && CSS.supports('rotate', 'y 1deg')
    && CSS.supports('transform-style', 'preserve-3d');

  return isSolidSupported;
}

// An HTML picture or box whose copies show what it shows: a picture loaded, and nothing it draws itself, such as an
// SVG shape, a canvas or a video. A placeholder without one, such as a token's letters or an NFT whose image is still
// loading, spins flat, as on iOS and Android, so the picture that comes in its place shows at once.
function getIsCopyable(asset: Element) {
  if (!(asset instanceof HTMLElement) || asset.matches('canvas, video') || asset.querySelector('svg, canvas, video')) {
    return false;
  }

  const images = asset instanceof HTMLImageElement ? [asset] : Array.from(asset.querySelectorAll('img'));
  return images.length > 0 && images.every((image) => image.complete && image.naturalWidth > 0);
}

function getCornerShare(asset: HTMLElement, width: number) {
  const radius = getComputedStyle(asset).borderTopLeftRadius;
  const value = parseFloat(radius) || 0;
  const share = radius.endsWith('%') ? value / 100 : value / width;

  return Math.min(Math.max(share, 0), 0.5);
}

function getSpinningAssets(header: HTMLElement) {
  return Array.from(header.querySelectorAll<HTMLElement>(`.${SPIN_COIN_CLASS}, .${SPIN_CARD_CLASS}`));
}

function getDoRectsOverlap(a: DOMRect, b: DOMRect) {
  return a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
}

/**
 * The asset spins with a thickness in its own place and box: darker copies of it stacked behind it make its edge, in its
 * own colors, and the last copy, turned, its back. Facing the viewer, it is the asset itself, which comes back once it
 * stops, so the stills that fly into the toast take the asset as it was.
 */
function spinSolidAsset(
  asset: HTMLElement, shape: SolidShape, keyframes: Keyframe[], options: KeyframeAnimationOptions,
) {
  const { thickness, cornerShare, isRinged } = shape;
  // The stand takes the asset's place with its classes, so what stands on the asset keeps its ring, and its own style,
  // but draws nothing of its own
  const stand = document.createElement('div');
  stand.className = asset.className;
  stand.style.cssText = asset.style.cssText;
  Object.assign(stand.style, {
    overflow: 'visible',
    containerType: 'size',
    perspective: SPIN_PERSPECTIVE,
    background: 'none',
    border: 'none',
    boxShadow: 'none',
  });
  const solid = document.createElement('div');
  // It turns about its middle, half its thickness behind the asset
  Object.assign(solid.style, {
    position: 'absolute',
    inset: '0',
    transformStyle: 'preserve-3d',
    transformOrigin: `50% 50% calc(${-thickness / 2} * 1cqw)`,
  });
  const makeLayer = (depth: number, style: Partial<CSSStyleDeclaration>) => {
    const layer = asset.cloneNode(true) as HTMLElement;
    layer.classList.remove(SPIN_COIN_CLASS, SPIN_CARD_CLASS);
    layer.setAttribute('aria-hidden', 'true');
    // Without the cut-out under a token's chain badge, as the spinning asset itself has none
    Object.assign(layer.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      margin: '0',
      boxShadow: 'none',
      webkitMaskImage: 'none',
      maskImage: 'none',
      translate: `0 0 calc(${-depth} * 1cqw)`,
      ...style,
    });
    return layer;
  };
  // A ringed asset's faces keep the ring its style draws
  const faceStyle: Partial<CSSStyleDeclaration> = {
    backfaceVisibility: 'hidden',
    ...(isRinged ? { boxShadow: '' } : undefined),
  };
  const rim = getRimMask(cornerShare);
  const back = makeLayer(thickness, { ...faceStyle, rotate: 'y 180deg' });
  const edge = Array.from({ length: SOLID_EDGE_LAYERS }, (_, index) => makeLayer(
    (thickness * (SOLID_EDGE_LAYERS - index)) / (SOLID_EDGE_LAYERS + 1),
    {
      filter: `brightness(${SOLID_EDGE_BRIGHTNESS})`,
      webkitMaskImage: rim,
      maskImage: rim,
      webkitMaskSize: '100% 100%',
      maskSize: '100% 100%',
    },
  ));
  const front = makeLayer(0, faceStyle);
  solid.append(back, ...edge, front);
  stand.append(solid);
  asset.replaceWith(stand);

  const animation = solid.animate(keyframes, options);
  const giveBack = () => requestMutation(() => {
    if (!stand.isConnected) return;

    // The stills may have hidden the asset in its place already
    asset.style.visibility = stand.style.visibility;
    stand.replaceWith(asset);
  });
  animation.finished.then(giveBack, giveBack);

  return animation;
}

// A ring along the asset's outline, drawn in a box of 100 by 100 stretched over it
function getRimMask(cornerShare: number) {
  const outer = getRoundedSquarePath(0, cornerShare * 100);
  const inner = getRoundedSquarePath(SOLID_EDGE_RIM, Math.max(cornerShare * 100 - SOLID_EDGE_RIM, 0));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none">'
    + `<path fill-rule="evenodd" d="${outer} ${inner}"/></svg>`;

  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

// Clockwise from the top left corner, `inset` in from each side of the box
function getRoundedSquarePath(inset: number, radius: number) {
  const near = inset + radius;
  const far = 100 - inset - radius;
  const end = 100 - inset;
  const arc = `A ${radius} ${radius} 0 0 1`;

  return `M ${near} ${inset} H ${far} ${arc} ${end} ${near} V ${far} ${arc} ${far} ${end} H ${near} `
    + `${arc} ${inset} ${far} V ${near} ${arc} ${near} ${inset} Z`;
}
