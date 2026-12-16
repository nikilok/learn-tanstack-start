import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { CHRISTMAS, SEASON_ATTR, SEASON_INIT_SCRIPT } from './season-init';

/** Runs the real init string at a fixed local time against a mocked `<html>`; returns the season stamped. */
function seasonAt(local: Date) {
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
  return attrs[SEASON_ATTR];
}

describe('season-init', () => {
  test('puts the hat on at the first minute of 1 December, not the last of 30 November', () => {
    expect(seasonAt(new Date(2026, 10, 30, 23, 59))).toBeUndefined();
    expect(seasonAt(new Date(2026, 11, 1, 0, 0))).toBe(CHRISTMAS);
  });

  test('keeps it on through Christmas and across the new year', () => {
    for (const day of [
      new Date(2026, 11, 16),
      new Date(2026, 11, 25),
      new Date(2026, 11, 31, 23, 59),
      new Date(2027, 0, 1, 0, 0),
    ]) {
      expect(seasonAt(day)).toBe(CHRISTMAS);
    }
  });

  test('takes it off after Twelfth Night', () => {
    expect(seasonAt(new Date(2027, 0, 5, 23, 59))).toBe(CHRISTMAS);
    expect(seasonAt(new Date(2027, 0, 6, 0, 0))).toBeUndefined();
  });

  test('leaves it off for the rest of the year', () => {
    for (const day of [
      new Date(2027, 1, 1),
      new Date(2027, 5, 15),
      new Date(2027, 10, 1),
    ]) {
      expect(seasonAt(day)).toBeUndefined();
    }
  });

  test('a document that throws never breaks the page', () => {
    const run = new Function('document', SEASON_INIT_SCRIPT) as (
      document: unknown,
    ) => void;
    expect(() => run({})).not.toThrow();
  });

  test('the CSS gate reads the attribute the script stamps', () => {
    const css = readFileSync(
      new URL('../components/ChristmasLogo.module.css', import.meta.url),
      'utf8',
    );
    expect(css).toContain(`html[${SEASON_ATTR}='${CHRISTMAS}']`);
  });
});
