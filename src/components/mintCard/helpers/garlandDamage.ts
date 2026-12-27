/*
 * Wear of the New Year garland from hard pulls. After a few bulbs pulled until they slip away the garland sparks, and
 * after a few more it tears and goes dark; a torn garland tears again every few slips. One wear serves every garland
 * on the page and lasts until the page reloads.
 * The iOS (`GarlandDamage.swift`) and Android (`GarlandDamage.kt`) apps port this file line by line.
 */

import { random } from '../../../util/random';

interface GarlandDamage {
  /** How many times a pulled bulb slipped away */
  snapCount: number;
  /** The slip from which the garland sparks */
  sparkAt: number;
  /** The slip that tears the garland next */
  breakAt: number;
  /** The links of the wire that tore, in the order they tore */
  breakLinks: number[];
  /** The bulbs that slipped away at least once */
  pulledBulbs: number[];
}

const SPARK_AT_MIN = 3;
const SPARK_AT_MAX = 15;
const BREAK_AT_MIN = 5;
const BREAK_AT_MAX = 25;
// At least two slips come between the first sparks and the tear
const BREAK_AFTER_SPARK = 3;
const TEAR_AGAIN_MIN = 2;
const TEAR_AGAIN_MAX = 5;

let damage: GarlandDamage | undefined;

export function getGarlandDamage() {
  if (!damage) {
    const sparkAt = random(SPARK_AT_MIN, SPARK_AT_MAX);
    const breakAt = random(Math.max(BREAK_AT_MIN, sparkAt + BREAK_AFTER_SPARK), BREAK_AT_MAX);
    damage = { snapCount: 0, sparkAt, breakAt, breakLinks: [], pulledBulbs: [] };
  }

  return damage;
}

/** Records a torn link and the slip that tears the garland next */
export function addGarlandTear(link: number) {
  const current = getGarlandDamage();
  current.breakLinks.push(link);
  current.breakAt = current.snapCount + random(TEAR_AGAIN_MIN, TEAR_AGAIN_MAX);
}

/** Mends the garland and draws new thresholds, as a reload of the page does */
export function resetGarlandDamage() {
  damage = undefined;
}
