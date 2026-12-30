import { requestMutation } from '../../../lib/fasterdom/fasterdom';
import { clamp, lerp, smoothStep } from '../../../util/math';

// A source drawn of parts turns into the story part by part as the window flies, and back. The source's background
// fills the window and fades into the story's. Each part goes on the screen, on a straight way however the window moves
// and tilts around it, to the place and the size of the story's part of the same name, only ever forward along the
// window's way:
// - a text changes its font size and gives way to the story's text, which comes in once it has gone;
// - the close button crossfades into the story's;
// - the card stays whole as it goes, growing into the story's card if the source can grow it. Once the window lands,
//   it gives way to the story's card, which on the way back turns into it.
// Parts without a counterpart go along with the nearest part that has one and fade out first.

export const STORY_PART_ATTRIBUTE = 'data-story-part';
const PART_SELECTOR = `[${STORY_PART_ATTRIBUTE}]`;
// Marks a story's part that looks unlike its counterpart in the source, which turns into it rather than covering it
const UNLIKE_ATTRIBUTE = 'data-story-unlike';
// What shows of a part that draws in a larger frame of its own, as `left top width height` in its own pixels
const SHOWN_ATTRIBUTE = 'data-story-shown';
// Set on the source's card while the story's card shows, which casts its own shadow, so the two never darken what is
// around them together: a card drops its shadow under it
const SHADOWLESS_ATTRIBUTE = 'data-story-shadowless';
// Marks the previous page's scene, which stays at its last frame as the next page takes over
const STORY_FROZEN_ATTRIBUTE = 'data-story-frozen';
// Marks what the story shows around its card, such as the background's icons beside it, which goes along with the card
// and keeps showing as it is: the source's background covering it is what hides it
const STORY_FOLLOWER_ATTRIBUTE = 'data-story-follows-card';
// Marks a picture of the source in the window, whose copies of the source's parts are not the story's
export const STORY_SNAPSHOT_ATTRIBUTE = 'data-story-snapshot';

export type StoryPartName = 'background' | 'pattern' | 'card' | 'title' | 'body' | 'button' | 'close';

/** How a source drawn of parts turns into the stories' first page */
export interface StorySourceMorph {
  /**
   * Prepares the copy of a part to grow into its counterpart's shape, giving what draws it `share` of the way there,
   * toward a counterpart `size` large in its own pixels
   */
  growPart?: (name: StoryPartName, copy: HTMLElement) => ((share: number, size: Size) => void) | undefined;
}

type PartKind = 'text' | 'icon' | 'card';

const MATCHED_PARTS: Partial<Record<StoryPartName, PartKind>> = {
  card: 'card',
  title: 'text',
  body: 'text',
  close: 'icon',
};

// Along the way from the source to the story, the source's texts go out first and the story's content comes in after
// them. The parts without a counterpart go out before both, and the background fades over most of the way.
const SOURCE_TEXT_FADE: [number, number] = [0.05, 0.42];
const STORY_CONTENT_FADE: [number, number] = [0.42, 0.8];
const UNMATCHED_FADE: [number, number] = [0, 0.3];
const BACKGROUND_FADE: [number, number] = [0.1, 0.9];
// Closing, the source's card keeps the story's card's size over the start of the way
const CARD_HANDOVER: [number, number] = [0.94, 1];
// Closing, the source's card comes over the story's over this part of the way, both in one shape, so the story's card,
// however it has moved on, turns into the source's
const CARD_CROSSFADE: [number, number] = [0.45, 0.95];
// After the window lands, the source's card gives way to the story's
const CARD_LEAVE_TIME = 0.25;
// The parts have landed in the story's this far along the window's way, while the window settles its last pixel
export const STORY_MORPH_LANDING = 0.99;

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Where a part stands in its frame, the source at its own size or the story's card at rest */
interface PartPlace {
  /** The element's own box, transformed */
  box: Rect;
  /** What shows of it: a text's lines, a card's shape within the frame it draws in, otherwise the box */
  rect: Rect;
  /** The element's own width, untransformed */
  ownWidth: number;
  /** What shows of it in its own pixels, untransformed */
  shownWidth: number;
  shownHeight: number;
  /** How much what holds the element scales it in the frame, which also scales the element's own `translate` */
  parentScale: number;
  fontSize: number;
}

/** What goes along with the story's card, where it stands at rest */
interface MeasuredFollower {
  element: HTMLElement;
  /** Its box in the story's frame */
  box: Rect;
  parentScale: number;
  /** Whether what holds it cuts it off at its edges */
  isClipped: boolean;
}

interface MeasuredPart {
  name: StoryPartName;
  from: PartPlace;
  story?: HTMLElement;
  to?: PartPlace;
  /** Whether the story's part looks as the source's does, so the source's can cover it at once */
  isLikeSource?: boolean;
}

/** The source as the stories keep it */
export interface StoryMorphSource {
  element: HTMLElement;
  /** Where the source stands on the screen, with the page under it at its own size */
  rect: Rect;
  radius: number;
  /** The opaque color under the source */
  backdropColor: string;
  /** The source's own inline styles, which the stories change while it is hidden or settles */
  inline: { filter: string; translate: string; scale: string };
}

/** Where every part of the source and its counterpart in the story stand, measured once as the motion starts */
export interface StoryMorphLayout {
  sourceWidth: number;
  sourceHeight: number;
  sourceColor: string;
  /** Where the story's frame stands on the screen at rest */
  cardOrigin: Point;
  parts: MeasuredPart[];
  followers: MeasuredFollower[];
  /** How far the source's CSS animations have run, as the delays that start its copy's from there, by element */
  animationDelays: { index: number; delays: string }[];
}

/** How the window carries the story's frame on the screen now */
export interface StoryWindowMapping {
  toScreen: (point: Point) => Point;
  toFrame: (point: Point) => Point;
}

interface MorphPart extends MeasuredPart {
  /** The part in the source's picture */
  copy: HTMLElement;
  /** Where the story's part stood on the screen as the window started closing */
  closingFrom?: Rect;
  copyOpacity: number;
  grow?: (share: number, size: Size) => void;
  /** The part with a counterpart that a part without one goes along with */
  leader?: MorphPart;
  storyInline?: { translate: string; scale: string; transformOrigin: string; opacity: string };
}

interface MorphFollower extends MeasuredFollower {
  inline: { translate: string; scale: string; transformOrigin: string };
  /** What holds it and cuts it off at its edges, which lets it out while it goes along */
  clip?: { element: HTMLElement; overflow: string };
}

export interface StoryMorph {
  /** Holds the source's picture in the window's part of the story's frame */
  snapshot: HTMLElement;
  /** The source's own color over the color under it, which fades with the source's background */
  backdrop: HTMLElement;
  /** The source's copy, its own size, scaled into the story's frame */
  copy: HTMLElement;
  source: StoryMorphSource;
  sourceWidth: number;
  sourceHeight: number;
  cardOrigin: Point;
  parts: MorphPart[];
  followers: MorphFollower[];
  background?: { copy: HTMLElement; box: Rect };
  /** The way the window goes now and how far the parts have gone along it, which they never go back on */
  leg?: { isOpening: boolean; progress: number };
  /** A close has turned the open back on its way, so the parts go back the way they came, the source's card all along */
  isTurnedBack?: boolean;
  /** The parts have landed in the story's, whose card shows under the source's as it leaves */
  hasLanded?: boolean;
}

/**
 * Measures the source's parts as the source stands and their counterparts in the story's `card` at rest, which must
 * not be transformed now. Runs in the measure phase.
 */
/** Whether the element is the story's own and shows, not in a scene left at its last frame or a picture of the source */
function isStoryShown(element: HTMLElement) {
  return Boolean(element.offsetParent)
    && !element.closest(`[${STORY_FROZEN_ATTRIBUTE}], [${STORY_SNAPSHOT_ATTRIBUTE}]`);
}

export function measureStoryMorph(card: HTMLElement, source: HTMLElement): StoryMorphLayout {
  const cardFrame = getFrame(card);
  const sourceFrame = getFrame(source);
  const storyParts = new Map<string, HTMLElement>();
  card.querySelectorAll<HTMLElement>(PART_SELECTOR).forEach((element) => {
    // The one shown, as the copy of a page that is left renders before the shown one, and not the previous page's
    // scene, which stays at its last frame, hidden, as this one takes over
    if (isStoryShown(element)) {
      storyParts.set(element.getAttribute(STORY_PART_ATTRIBUTE)!, element);
    }
  });

  const parts = Array.from(source.querySelectorAll<HTMLElement>(PART_SELECTOR), (element): MeasuredPart => {
    const name = element.getAttribute(STORY_PART_ATTRIBUTE) as StoryPartName;
    const story = MATCHED_PARTS[name] ? storyParts.get(name) : undefined;

    return {
      name,
      from: measurePlace(element, sourceFrame, name),
      story,
      to: story && measurePlace(story, cardFrame, name),
      isLikeSource: !story?.hasAttribute(UNLIKE_ATTRIBUTE),
    };
  });

  const followers = Array.from(card.querySelectorAll<HTMLElement>(`[${STORY_FOLLOWER_ATTRIBUTE}]`))
    .filter(isStoryShown)
    .map((element): MeasuredFollower => {
      const { box, parentScale } = measurePlace(element, cardFrame, 'pattern');
      const holder = element.parentElement;
      const isClipped = Boolean(holder && holder !== card && getComputedStyle(holder).overflow !== 'visible');

      return {
        element, box, parentScale, isClipped,
      };
    });

  // The copy's CSS animations start over, so they start from where the source's stand
  const elements: Element[] = [source, ...Array.from(source.querySelectorAll('*'))];
  const delaysByIndex = new Map<number, string[]>();
  source.getAnimations({ subtree: true }).forEach((animation) => {
    if (!(animation instanceof CSSAnimation) || !(animation.effect instanceof KeyframeEffect)) return;

    const index = elements.indexOf(animation.effect.target!);
    if (index < 0) return;

    const delay = Number(animation.effect.getTiming().delay ?? 0) - Number(animation.currentTime ?? 0);
    delaysByIndex.set(index, [...delaysByIndex.get(index) ?? [], `${delay / 1000}s`]);
  });

  return {
    sourceWidth: source.offsetWidth,
    sourceHeight: source.offsetHeight,
    sourceColor: getComputedStyle(source).backgroundColor,
    cardOrigin: { x: cardFrame.rect.left, y: cardFrame.rect.top },
    parts,
    followers,
    animationDelays: Array.from(delaysByIndex, ([index, delays]) => ({ index, delays: delays.join(', ') })),
  };
}

/**
 * Builds the source's picture part by part in the story's `card`, `frameWidth` wide, from the source's copy laid out as
 * `layout` measured it. Runs in the mutation phase.
 */
export function buildStoryMorph(
  card: HTMLElement,
  frameWidth: number,
  source: StoryMorphSource,
  layout: StoryMorphLayout,
  sourceMorph?: StorySourceMorph,
): StoryMorph {
  const scale = frameWidth / layout.sourceWidth;
  const snapshot = document.createElement('div');
  snapshot.setAttribute('aria-hidden', 'true');
  snapshot.setAttribute(STORY_SNAPSHOT_ATTRIBUTE, '');
  snapshot.inert = true;
  Object.assign(snapshot.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: `${frameWidth}px`,
    height: `${layout.sourceHeight * scale}px`,
    overflow: 'hidden',
    pointerEvents: 'none',
  });

  const backdrop = document.createElement('div');
  Object.assign(backdrop.style, {
    position: 'absolute',
    inset: '0',
    backgroundColor: source.backdropColor,
    backgroundImage: `linear-gradient(${layout.sourceColor}, ${layout.sourceColor})`,
  });
  snapshot.appendChild(backdrop);

  // The copy shows the source as it is on its own, whatever the stories have done to it, with its parts free to leave
  // its edges
  const copy = source.element.cloneNode(true) as HTMLElement;
  Object.assign(copy.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: `${layout.sourceWidth}px`,
    height: `${layout.sourceHeight}px`,
    margin: '0',
    boxSizing: 'border-box',
    transformOrigin: '0 0',
    transform: `scale(${scale})`,
    filter: source.inline.filter,
    translate: source.inline.translate,
    scale: source.inline.scale,
    overflow: 'visible',
    backgroundColor: 'transparent',
  });
  const copyElements: HTMLElement[] = [copy, ...Array.from(copy.querySelectorAll<HTMLElement>('*'))];
  layout.animationDelays.forEach(({ index, delays }) => {
    const element = copyElements[index];
    if (element) element.style.animationDelay = delays;
  });
  // Otherwise the browser may draw the rest of the copy first, and its pictures some frames later
  copy.querySelectorAll('img').forEach((image) => {
    image.decoding = 'sync';
  });
  snapshot.appendChild(copy);

  let background: StoryMorph['background'];
  const parts: MorphPart[] = [];
  copy.querySelectorAll<HTMLElement>(PART_SELECTOR).forEach((partCopy, i) => {
    const part = layout.parts[i];
    if (!part) return;

    const parent = partCopy.parentElement;
    if (parent && parent !== copy) parent.style.overflow = 'visible';
    if (part.name === 'background') {
      background = { copy: partCopy, box: part.from.box };
      return;
    }

    // The texts go over the card on their ways
    if (MATCHED_PARTS[part.name] === 'text') {
      partCopy.style.position = 'relative';
      partCopy.style.zIndex = '1';
    }
    const { story } = part;
    parts.push({
      ...part,
      copy: partCopy,
      copyOpacity: Number(partCopy.style.opacity || 1),
      grow: story ? sourceMorph?.growPart?.(part.name, partCopy) : undefined,
      storyInline: story && {
        translate: story.style.translate,
        scale: story.style.scale,
        transformOrigin: story.style.transformOrigin,
        opacity: story.style.opacity,
      },
    });
  });
  const matched = parts.filter(({ to }) => to);
  parts.forEach((part) => {
    if (!part.to) part.leader = findNearest(part, matched);
  });
  card.appendChild(snapshot);

  const followers = layout.followers.map((follower): MorphFollower => {
    const { element, isClipped } = follower;
    const holder = element.parentElement;
    const clip = isClipped && holder ? { element: holder, overflow: holder.style.overflow } : undefined;
    if (clip) clip.element.style.overflow = 'visible';

    return {
      ...follower,
      inline: {
        translate: element.style.translate,
        scale: element.style.scale,
        transformOrigin: element.style.transformOrigin,
      },
      clip,
    };
  });

  return {
    snapshot,
    backdrop,
    copy,
    source,
    sourceWidth: layout.sourceWidth,
    sourceHeight: layout.sourceHeight,
    cardOrigin: layout.cardOrigin,
    parts,
    followers,
    background,
  };
}

/**
 * Draws the morph `progress` along the way, from 0 at the source to 1 open, in a window of `windowHeight` of the
 * story's frame, which is `frameWidth` wide and which `mapping` carries on the screen. Returns how much of the story's
 * content shows.
 */
export function applyStoryMorph(
  morph: StoryMorph,
  {
    progress, isOpening, frameWidth, windowHeight, mapping, landingScale = 1,
  }: {
    progress: number;
    isOpening: boolean;
    frameWidth: number;
    windowHeight: number;
    mapping: StoryWindowMapping;
    /** How much smaller than the source a flick lands the window, which then springs back */
    landingScale?: number;
  },
) {
  const scale = frameWidth / morph.sourceWidth;
  // The parts go only forward along the way, where the window's springs carry it a little past its end and back
  const t = clamp(progress, 0, 1);
  if (morph.leg?.isOpening !== isOpening) {
    // Only an open cut short turns back; a window that has opened closes from where the story's parts stand
    morph.isTurnedBack = !isOpening && morph.leg?.isOpening === true && morph.leg.progress < 1 && !morph.hasLanded;
    morph.leg = { isOpening, progress: t };
    if (morph.isTurnedBack) {
      morph.parts.forEach((part) => {
        part.closingFrom = undefined;
      });
    } else if (!isOpening) {
      // Closing from wherever the story's parts stand, as a drag left them
      morph.parts.forEach((part) => {
        if (!part.to) return;

        part.closingFrom = toWindowScreen(mapping, part.to.rect);
      });
    }
  }
  morph.leg.progress = isOpening ? Math.max(morph.leg.progress, t) : Math.min(morph.leg.progress, t);
  const way = morph.leg.progress;
  const contentShare = smoothStep(...STORY_CONTENT_FADE, way);
  const backgroundShare = smoothStep(...BACKGROUND_FADE, t);
  const sourceRect = scaleRectAbout(morph.source.rect, landingScale);
  const toSource = (rect: Rect) => toSourceScreen(morph, sourceRect, rect);
  const toStory = (part: MorphPart, rect: Rect) => (
    !isOpening && part.closingFrom ? part.closingFrom : toStoryScreen(morph, rect)
  );

  morph.snapshot.style.height = `${windowHeight}px`;
  morph.backdrop.style.opacity = String(1 - backgroundShare);
  // The source's background fills the window
  if (morph.background) {
    const { copy, box } = morph.background;
    const stretch = windowHeight / scale / morph.sourceHeight;
    copy.style.translate = `0 ${(box.top + box.height / 2) * (stretch - 1)}px`;
    copy.style.scale = `1 ${stretch}`;
    copy.style.opacity = String(1 - backgroundShare);
  }

  // Where the parts with a counterpart stand on the screen now and stood in the source, and how much they have grown
  const placed = new Map<MorphPart, { center: Point; sourceCenter: Point; growth: number }>();
  morph.parts.forEach((part) => {
    const {
      name, copy, from, story, to, grow,
    } = part;
    if (!story || !to) return;

    const kind = MATCHED_PARTS[name]!;
    if (kind === 'card') {
      const sourceBox = toSource(from.box);
      const storyBox = toStory(part, to.rect);
      // Screen pixels to the card's own pixel, the card's middle, and how far it has grown, its own size growing
      // with it: opening, the source's card covers the story's, which looks as it does, at the story's card's size, and
      // gives way to it once the window lands. Closing, or opening into a card unlike it, the story's card turns into
      // the source's: both take one shape all the way, and the source's comes over the story's over much of the way, as
      // the story's card has moved on from how the source's looks.
      const sourceUnit = sourceBox.width / from.ownWidth;
      const unit = lerp(sourceUnit, storyBox.width / to.shownWidth, way);
      const center = lerpPoint(getCenter(sourceBox), getCenter(storyBox), way);
      const isAlongOpen = isOpening || morph.isTurnedBack;
      const isOneShape = !isAlongOpen || !part.isLikeSource;
      const growth = grow ? (isAlongOpen ? way : clamp(way / CARD_HANDOVER[0], 0, 1)) : 0;
      grow?.(growth, { width: to.shownWidth, height: to.shownHeight });
      const copyShare = isAlongOpen ? 1 : 1 - smoothStep(...CARD_CROSSFADE, way);
      // The copy's own size as it has grown, in the source's pixels
      const fromUnit = from.box.width / from.ownWidth;
      const ownWidth = lerp(from.ownWidth, to.shownWidth, growth);
      const ownHeight = lerp(from.box.height / fromUnit, to.shownHeight, growth);
      const storyMove = isOneShape
        ? placeOnScreen(story, to, 1, mapping, center, ownWidth * unit, undefined, ownHeight * unit)
        : placeOnScreen(story, to, 1, mapping, center, to.shownWidth * unit);
      // What goes along with the card moves and grows as the card's points around it do
      morph.followers.forEach(({ element, box, parentScale }) => {
        const shiftX = storyMove.shiftX + (storyMove.scaleX - 1) * (box.left - storyMove.box.left);
        const shiftY = storyMove.shiftY + (storyMove.scaleY - 1) * (box.top - storyMove.box.top);
        element.style.transformOrigin = '0 0';
        element.style.translate = `${shiftX / parentScale}px ${shiftY / parentScale}px`;
        element.style.scale = `${storyMove.scaleX} ${storyMove.scaleY}`;
      });
      const isStoryShown = !(isAlongOpen ? !morph.hasLanded : copyShare >= 1);
      story.style.opacity = isStoryShown ? '' : '0';
      copy.toggleAttribute(SHADOWLESS_ATTRIBUTE, isStoryShown);
      placeOnScreen(copy, from, scale, mapping, center, ownWidth * unit, {
        width: ownWidth * fromUnit, height: ownHeight * fromUnit,
      });
      copy.style.opacity = String(copyShare * part.copyOpacity);
      placed.set(part, { center, sourceCenter: getCenter(sourceBox), growth: unit / sourceUnit });
      return;
    }

    const sourceShown = toSource(from.rect);
    const storyShown = toStory(part, to.rect);
    // A text goes from the source's font size to the story's, which the source's text keeps, and the close button
    // from the source's size to the story's
    const sourceFontSize = (from.fontSize * sourceShown.width) / from.rect.width;
    const sourceScale = kind === 'text' ? sourceFontSize / to.fontSize : sourceShown.width / storyShown.width;
    const storyScale = lerp(sourceScale, 1, way);
    const center = name === 'close'
      ? getCornerCenter(sourceRect, sourceShown, to.rect, frameWidth, way, mapping)
      : lerpPoint(getCenter(sourceShown), getCenter(storyShown), way);
    const width = storyShown.width * storyScale;
    placeOnScreen(story, to, 1, mapping, center, width);
    const copyWidth = kind === 'text' ? (sourceShown.width * storyScale) / sourceScale : width;
    placeOnScreen(copy, from, scale, mapping, center, copyWidth);
    const copyShare = kind === 'text' ? 1 - smoothStep(...SOURCE_TEXT_FADE, way) : 1 - contentShare;
    copy.style.opacity = String(copyShare * part.copyOpacity);
    placed.set(part, { center, sourceCenter: getCenter(sourceShown), growth: storyScale / sourceScale });
  });

  // The parts without a counterpart keep their places against the nearest part that has one
  morph.parts.forEach((part) => {
    const { copy, from, leader } = part;
    if (part.to) return;

    const sourceShown = toSource(from.rect);
    const sourceCenter = getCenter(sourceShown);
    const lead = leader && placed.get(leader);
    const growth = lead?.growth ?? 1;
    const center = lead
      ? {
        x: lead.center.x + (sourceCenter.x - lead.sourceCenter.x) * growth,
        y: lead.center.y + (sourceCenter.y - lead.sourceCenter.y) * growth,
      }
      : sourceCenter;
    placeOnScreen(copy, from, scale, mapping, center, sourceShown.width * growth);
    copy.style.opacity = String((1 - smoothStep(...UNMATCHED_FADE, way)) * part.copyOpacity);
  });

  return contentShare;
}

/** The source's picture as the source itself, for the source to take over from */
export function resetStoryMorphPicture(morph: StoryMorph) {
  Object.assign(morph.snapshot.style, {
    width: `${morph.sourceWidth}px`,
    height: `${morph.sourceHeight}px`,
    borderRadius: `${morph.source.radius}px`,
  });
  morph.copy.style.transform = '';
  morph.backdrop.style.opacity = '1';
  if (morph.background) {
    Object.assign(morph.background.copy.style, { translate: '', scale: '', opacity: '' });
  }
  morph.parts.forEach(({
    copy, copyOpacity, grow, to,
  }) => {
    if (to) grow?.(0, { width: to.shownWidth, height: to.shownHeight });
    Object.assign(copy.style, { translate: '', scale: '', opacity: copyOpacity < 1 ? String(copyOpacity) : '' });
  });
}

/** Gives the story's parts their own places and looks back */
export function releaseStoryParts(morph: StoryMorph) {
  morph.parts.forEach(({ story, storyInline }) => {
    if (story && storyInline) Object.assign(story.style, storyInline);
  });
  morph.followers.forEach(({ element, inline, clip }) => {
    Object.assign(element.style, inline);
    if (clip) clip.element.style.overflow = clip.overflow;
  });
}

/**
 * Fades out what is left of the source's picture over the story once the window has landed, the source's card giving
 * way to the story's, and removes the picture. Gives what removes it at once.
 */
export function leaveStoryMorph(morph: StoryMorph) {
  const { snapshot } = morph;
  morph.hasLanded = true;
  // The story's card shows under the source's from this frame, its own shadow and all
  morph.parts.forEach(({ name, copy, story }) => {
    if (name !== 'card') return;
    copy.setAttribute(SHADOWLESS_ATTRIBUTE, '');
    if (story) story.style.opacity = '';
  });
  const animation = snapshot.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: CARD_LEAVE_TIME * 1000,
    easing: 'ease-in-out',
    fill: 'forwards',
  });
  animation.onfinish = () => requestMutation(() => snapshot.remove());

  return () => {
    animation.cancel();
    snapshot.remove();
  };
}

/**
 * Moves and scales `element`, which stands at `place` in a frame `frameScale` times smaller than the story's, so that
 * what shows of it is `width` wide on the screen in its own proportions, with its middle at `center` on the screen. The
 * window stretches what it carries unevenly, which the element's scale undoes across and down, so that only its slant
 * stays. A `size` is what shows of an element that has grown since it was measured, from its box's top left corner.
 * Given a `height`, what shows of it is that tall on the screen instead.
 */
function placeOnScreen(
  element: HTMLElement,
  place: PartPlace,
  frameScale: number,
  mapping: StoryWindowMapping,
  center: Point,
  width: number,
  size?: { width: number; height: number },
  height?: number,
) {
  const at = mapping.toFrame(center);
  const box = scaleRect(place.box, frameScale);
  const rect = scaleRect(size ? { left: place.box.left, top: place.box.top, ...size } : place.rect, frameScale);
  const origin = mapping.toScreen(at);
  const across = mapping.toScreen({ x: at.x + 1, y: at.y });
  const down = mapping.toScreen({ x: at.x, y: at.y + 1 });
  const scaleX = width / Math.hypot(across.x - origin.x, across.y - origin.y) / rect.width;
  const scaleY = (height ?? (width * rect.height) / rect.width) / Math.hypot(down.x - origin.x, down.y - origin.y)
    / rect.height;
  // The element scales about its box's top left corner, which what shows of it is offset from
  const shiftX = at.x - (rect.width * scaleX) / 2 - box.left - scaleX * (rect.left - box.left);
  const shiftY = at.y - (rect.height * scaleY) / 2 - box.top - scaleY * (rect.top - box.top);
  const parentUnit = frameScale * place.parentScale;

  element.style.transformOrigin = '0 0';
  element.style.translate = `${shiftX / parentUnit}px ${shiftY / parentUnit}px`;
  element.style.scale = `${scaleX} ${scaleY}`;

  return {
    box, shiftX, shiftY, scaleX, scaleY,
  };
}

/**
 * Where a close button stands on the screen `way` along: it keeps to the window's top corner nearest to it, as the
 * source's and the story's each keep to theirs, standing off it as far as the source's does on the source, in screen
 * pixels, and as far as the story's does in the story once open, so it never leaves the window's corner as the corners
 * lead or trail. `storyShown` is in the story's frame, which is `frameWidth` wide.
 */
function getCornerCenter(
  sourceRect: Rect, sourceShown: Rect, storyShown: Rect, frameWidth: number, way: number, mapping: StoryWindowMapping,
): Point {
  const isEnd = getCenter(sourceShown).x > getCenter(sourceRect).x;
  const corner = { x: isEnd ? frameWidth : 0, y: 0 };
  const origin = mapping.toScreen(corner);
  const across = mapping.toScreen({ x: corner.x + 1, y: corner.y });
  const down = mapping.toScreen({ x: corner.x, y: corner.y + 1 });
  const acrossScale = Math.hypot(across.x - origin.x, across.y - origin.y) || 1;
  const downScale = Math.hypot(down.x - origin.x, down.y - origin.y) || 1;
  // Off the corner in the frame's own pixels: the source's as the window shows it now, and the story's
  const sourceCenter = getCenter(sourceShown);
  const storyCenter = getCenter(storyShown);
  const offset = lerpPoint(
    {
      x: (isEnd ? sourceRect.left + sourceRect.width - sourceCenter.x : sourceCenter.x - sourceRect.left) / acrossScale,
      y: (sourceCenter.y - sourceRect.top) / downScale,
    },
    { x: isEnd ? frameWidth - storyCenter.x : storyCenter.x, y: storyCenter.y },
    way,
  );

  return mapping.toScreen({ x: corner.x + (isEnd ? -offset.x : offset.x), y: corner.y + offset.y });
}

/** How many pixels of the screen a pixel of the frame takes at `point` */
function getLocalScale(mapping: StoryWindowMapping, point: Point) {
  const origin = mapping.toScreen(point);
  const across = mapping.toScreen({ x: point.x + 1, y: point.y });
  const down = mapping.toScreen({ x: point.x, y: point.y + 1 });
  const area = Math.abs((across.x - origin.x) * (down.y - origin.y) - (across.y - origin.y) * (down.x - origin.x));

  return Math.sqrt(area) || 1;
}

/** Where `rect` of the source stands on the screen with the source at `sourceRect` */
function toSourceScreen({ sourceWidth }: StoryMorph, sourceRect: Rect, rect: Rect): Rect {
  const scale = sourceRect.width / sourceWidth;

  return {
    left: sourceRect.left + rect.left * scale,
    top: sourceRect.top + rect.top * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  };
}

/** Where `rect` of the story's frame stands on the screen at rest */
function toStoryScreen({ cardOrigin }: StoryMorph, rect: Rect): Rect {
  return { ...rect, left: cardOrigin.x + rect.left, top: cardOrigin.y + rect.top };
}

/** Where `rect` of the story's frame stands on the screen as the window carries it, its middle and its size */
function toWindowScreen(mapping: StoryWindowMapping, rect: Rect): Rect {
  const center = getCenter(rect);
  const scale = getLocalScale(mapping, center);
  const { x, y } = mapping.toScreen(center);
  const width = rect.width * scale;
  const height = rect.height * scale;

  return {
    left: x - width / 2, top: y - height / 2, width, height,
  };
}

/** The part of `parts` nearest to `part` in the source */
function findNearest(part: MorphPart, parts: MorphPart[]) {
  const center = getCenter(part.from.rect);
  let nearest: MorphPart | undefined;
  let nearestDistance = Infinity;
  parts.forEach((other) => {
    const {
      left, top, width, height,
    } = other.from.rect;
    const distance = Math.hypot(
      Math.max(left - center.x, 0, center.x - left - width),
      Math.max(top - center.y, 0, center.y - top - height),
    );
    if (distance < nearestDistance) {
      nearest = other;
      nearestDistance = distance;
    }
  });

  return nearest;
}

/** The element's rect on the screen, and how many of its own pixels there are in a pixel of the screen */
function getFrame(element: HTMLElement) {
  const rect = element.getBoundingClientRect();

  return { rect, unit: rect.width ? element.offsetWidth / rect.width : 1 };
}

function measurePlace(element: HTMLElement, frame: ReturnType<typeof getFrame>, name: StoryPartName): PartPlace {
  const box = toFrame(element.getBoundingClientRect(), frame);
  const ownWidth = element.offsetWidth || box.width;
  const ownHeight = element.offsetHeight || box.height;
  let rect = box;
  let shownWidth = ownWidth;
  let shownHeight = ownHeight;
  const shown = element.getAttribute(SHOWN_ATTRIBUTE)?.split(' ').map(Number);
  if (MATCHED_PARTS[name] === 'text') {
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = range.getBoundingClientRect();
    if (lines.width && lines.height) rect = toFrame(lines, frame);
  } else if (shown?.length === 4 && shown.every(Number.isFinite)) {
    const scaleX = box.width / ownWidth;
    const scaleY = box.height / ownHeight;
    rect = {
      left: box.left + shown[0] * scaleX,
      top: box.top + shown[1] * scaleY,
      width: shown[2] * scaleX,
      height: shown[3] * scaleY,
    };
    [shownWidth, shownHeight] = [shown[2], shown[3]];
  }
  const parent = element.parentElement;
  const parentWidth = parent?.offsetWidth;

  return {
    box,
    rect,
    ownWidth,
    shownWidth,
    shownHeight,
    parentScale: parent && parentWidth ? (parent.getBoundingClientRect().width * frame.unit) / parentWidth : 1,
    fontSize: parseFloat(getComputedStyle(element).fontSize) || 1,
  };
}

function toFrame(rect: DOMRect, { rect: frame, unit }: ReturnType<typeof getFrame>): Rect {
  return {
    left: (rect.left - frame.left) * unit,
    top: (rect.top - frame.top) * unit,
    width: rect.width * unit,
    height: rect.height * unit,
  };
}

function scaleRectAbout(rect: Rect, scale: number): Rect {
  const { x, y } = getCenter(rect);
  const width = rect.width * scale;
  const height = rect.height * scale;

  return {
    left: x - width / 2, top: y - height / 2, width, height,
  };
}

function scaleRect(rect: Rect, scale: number): Rect {
  return {
    left: rect.left * scale, top: rect.top * scale, width: rect.width * scale, height: rect.height * scale,
  };
}

function getCenter(rect: Rect): Point {
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function lerpPoint(from: Point, to: Point, t: number): Point {
  return { x: lerp(from.x, to.x, t), y: lerp(from.y, to.y, t) };
}
