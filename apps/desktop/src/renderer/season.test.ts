import { describe, expect, test } from 'bun:test';

import {
  CHRISTMAS_FROM as WEB_FROM,
  CHRISTMAS_TO as WEB_TO,
  SEASON_ATTR,
  SEASON_INIT_SCRIPT,
} from '../../../web/src/scripts/season-init.ts';
import { CHRISTMAS_FROM, CHRISTMAS_TO, isChristmas } from './season.ts';

/** The web's decision for a local time: its real init script, run against a fixed clock. */
function webDecides(local: Date): boolean {
  const attrs: Record<string, string> = {};
  const FixedDate = function FixedDate() {
    return local;
  } as unknown as DateConstructor;
  const run = new Function('Date', 'document', SEASON_INIT_SCRIPT) as (
    date: DateConstructor,
    document: unknown,
  ) => void;
  run(FixedDate, {
    documentElement: {
      setAttribute: (name: string, value: string) => {
        attrs[name] = value;
      },
    },
  });
  return attrs[SEASON_ATTR] !== undefined;
}

describe('the desktop hat season', () => {
  test('is the web window: 1 December to 5 January', () => {
    expect(CHRISTMAS_FROM).toBe(WEB_FROM);
    expect(CHRISTMAS_TO).toBe(WEB_TO);
  });

  test('decides every day of two years as the web does', () => {
    const days: Date[] = [];
    for (let d = new Date(2026, 0, 1, 12); d.getFullYear() < 2028; ) {
      days.push(d);
      d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12);
    }
    const disagree = days
      .filter((d) => isChristmas(d) !== webDecides(d))
      .map((d) => d.toDateString());
    expect(disagree).toEqual([]);
    // 31 days of December and 5 of January in each year: the comparison is not vacuous.
    expect(days.filter(isChristmas)).toHaveLength(72);
  });

  test('turns at local midnight on both edges', () => {
    expect(isChristmas(new Date(2026, 10, 30, 23, 59))).toBe(false);
    expect(isChristmas(new Date(2026, 11, 1, 0, 0))).toBe(true);
    expect(isChristmas(new Date(2027, 0, 5, 23, 59))).toBe(true);
    expect(isChristmas(new Date(2027, 0, 6, 0, 0))).toBe(false);
  });
});
