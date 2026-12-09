import { describe, expect, test } from 'bun:test';

import {
  limitedUntil,
  limitNotice,
  limitToolNote,
  PageLimitError,
} from './limit';

// 2027-01-15T08:00:00Z, a Friday.
const UNTIL = 1_800_000_000_000;
const LONDON = { locale: 'en-GB', timeZone: 'Europe/London' };

describe('limitedUntil', () => {
  test('the time a view over the limit named', () => {
    expect(limitedUntil(new PageLimitError(UNTIL))).toBe(UNTIL);
  });

  test('an error of the same name from another copy of the module still reads', () => {
    const copy = Object.assign(new Error('Page limit reached'), {
      name: 'PageLimitError',
      until: UNTIL,
    });
    expect(limitedUntil(copy)).toBe(UNTIL);
  });

  test('any other failure is not the limit', () => {
    expect(limitedUntil(new Error('Internal server error'))).toBeNull();
    expect(limitedUntil(new TypeError('Failed to fetch'))).toBeNull();
    expect(limitedUntil('PageLimitError')).toBeNull();
    expect(limitedUntil({ name: 'PageLimitError', until: UNTIL })).toBeNull();
    expect(limitedUntil(null)).toBeNull();
    expect(limitedUntil(undefined)).toBeNull();
  });

  test('a limit naming no usable time is not read as one', () => {
    for (const until of [
      undefined,
      null,
      '1800000000000',
      Number.NaN,
      Infinity,
    ])
      expect(
        limitedUntil(
          Object.assign(new Error('x'), { name: 'PageLimitError', until }),
        ),
      ).toBeNull();
  });
});

describe('limitNotice', () => {
  test('says the limit and when more can be opened, by clock time and named day', () => {
    expect(limitNotice(UNTIL, LONDON)).toEqual({
      title: 'That’s the limit for company pages for now',
      detail:
        'You can open more after 08:00 on Friday. Search still works in the meantime.',
    });
  });

  test('the time is the visitor’s own: another zone can name another day', () => {
    expect(
      limitNotice(UNTIL, { locale: 'en-GB', timeZone: 'Pacific/Auckland' })
        .detail,
    ).toContain('after 21:00 on Friday');
    expect(
      limitNotice(UNTIL, { locale: 'en-GB', timeZone: 'America/Los_Angeles' })
        .detail,
    ).toContain('after 00:00 on Friday');
    expect(
      limitNotice(UNTIL, { locale: 'en-GB', timeZone: 'Pacific/Honolulu' })
        .detail,
    ).toContain('after 22:00 on Thursday');
  });

  test('never counts from now, so a page left open still reads true', () => {
    const { title, detail } = limitNotice(UNTIL, LONDON);
    expect(`${title} ${detail}`).not.toMatch(
      /today|tomorrow|in \d+ (hours|minutes)/i,
    );
  });

  test('carries no em dash', () => {
    const { title, detail } = limitNotice(UNTIL, LONDON);
    expect(`${title} ${detail}`).not.toContain('—');
  });
});

describe('limitToolNote', () => {
  const note = limitToolNote(UNTIL);

  test('names the limit, and the instant more can be loaded in no zone but UTC', () => {
    expect(note).toContain('the limit for company pages has been reached');
    expect(note).toContain('after 2027-01-15T08:00:00.000Z');
  });

  test('says it is no missing record, and that asking again sooner is refused', () => {
    expect(note).toContain('This is not a missing record.');
    expect(note).toContain('a request before then is refused');
    expect(note).not.toMatch(/try again shortly/i);
  });
});
