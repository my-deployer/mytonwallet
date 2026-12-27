import { clamp } from './math';

export function moveTab<T>(order: T[], fromIndex: number, toIndex: number): T[] {
  const result = order.slice();
  const [tab] = result.splice(fromIndex, 1);
  result.splice(toIndex, 0, tab);

  return result;
}

export interface TabDrag {
  fromIndex: number;
  toIndex: number;
  slots: number[];
  room: number;
}

/**
 * The places of a tab lifted at `fromIndex`, from where each tab of the bar starts and how long it is, in pixels along
 * the bar. Tabs may differ in length: in a place before its own the lifted tab starts where that place's tab starts,
 * and in a place after it ends where that tab ends.
 */
export function getTabPlaces(
  starts: number[], sizes: number[], fromIndex: number,
): Pick<TabDrag, 'slots' | 'room'> | undefined {
  const direction = Math.sign(starts[1] - starts[0]);
  if (!direction) return undefined;

  // The edge each tab starts from when read in the bar's direction, which is its right edge in a right-to-left bar
  const leads = starts.map((start, index) => (direction > 0 ? start : -(start + sizes[index])));
  const lead = leads[fromIndex];
  const size = sizes[fromIndex];
  const slots = leads.map((place, index) => {
    if (index === fromIndex) return 0;

    return direction * (index < fromIndex ? place - lead : place + sizes[index] - size - lead);
  });
  // The lifted tab and the gap after it, or before it for the last tab
  const room = fromIndex < leads.length - 1
    ? leads[fromIndex + 1] - lead
    : lead + size - leads[fromIndex - 1] - sizes[fromIndex - 1];

  return { slots, room: direction * room };
}

/** Takes the dragged tab `delta` pixels from its place, keeping it on the bar, and finds the place it would take */
export function getTabDragPosition(slots: number[], delta: number) {
  const offset = clamp(delta, Math.min(...slots), Math.max(...slots));
  const toIndex = slots.reduce((nearest, slot, index) => {
    return Math.abs(offset - slot) < Math.abs(offset - slots[nearest]) ? index : nearest;
  }, 0);

  return { offset, toIndex };
}

export function getTabShift(index: number, drag?: TabDrag) {
  if (!drag) return 0;

  const { fromIndex, toIndex, room } = drag;
  if (fromIndex < toIndex && index > fromIndex && index <= toIndex) return -room;
  if (toIndex < fromIndex && index >= toIndex && index < fromIndex) return room;

  return 0;
}
