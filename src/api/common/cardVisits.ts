import type { ApiWalletCardEffect, ApiWalletCardVisit } from '../types';

import { HOUR } from '../../util/dateFormat';

const ANXIETY_THRESHOLD = 5;
const NIGHT_THRESHOLD = 3;
const MORNING_HOUR = 6;

/** Only the current verified selection keeps visit times, in memory on this device. */
export function createCardVisitRecorder() {
  let checks: number[] = [];
  let morning: number | undefined;
  let nightVisits = 0;
  let lastVisit = 0;

  return (effects: ApiWalletCardEffect[], now: number): ApiWalletCardVisit => {
    const result: ApiWalletCardVisit = {};
    if (now < lastVisit) {
      checks = [];
      nightVisits = 0;
    }
    if (effects.some(({ type }) => type === 'anxietyIndex')) {
      checks = checks.filter((time) => time > now - HOUR);
      checks.push(now);
      if (checks.length >= ANXIETY_THRESHOLD) {
        result.anxietyIndex = {
          visitCount: checks.length, previousVisitAt: lastVisit, expiresAt: checks[0] + HOUR,
        };
      }
    } else {
      checks = [];
    }

    const todayMorning = new Date(now).setHours(MORNING_HOUR, 0, 0, 0);
    if (now < todayMorning && effects.some(({ type }) => type === 'nightShift')) {
      if (morning !== todayMorning) nightVisits = 0;
      morning = todayMorning;
      nightVisits++;
      if (nightVisits >= NIGHT_THRESHOLD) {
        result.nightShift = { visitCount: nightVisits, openedAt: now, expiresAt: morning };
      }
    } else {
      nightVisits = 0;
    }
    lastVisit = now;
    return result;
  };
}
