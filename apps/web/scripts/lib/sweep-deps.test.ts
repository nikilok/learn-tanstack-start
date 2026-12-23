import { describe, expect, test } from 'bun:test';

import { makeFakeSql } from '../../src/lib/websites/fake-sql.ts';
import { makeSweepDeps } from './sweep-deps.ts';

describe('makeSweepDeps', () => {
  const { sql, calls } = makeFakeSql();
  const deps = makeSweepDeps(sql, () => {});
  const footer = (text: string) => `<footer>${text}</footer>`;

  test('the number check reads the statutory wording the token match misses', () => {
    // The re-walk's misses: dropped zeros, a prefix apart from its digits, digit groups.
    expect(
      deps.hasCompanyNumber(footer('Company No. 123456'), '00123456'),
    ).toBe(true);
    expect(
      deps.hasCompanyNumber(
        footer('Registered in England under number OC 123456'),
        'OC123456',
      ),
    ).toBe(true);
    expect(
      deps.hasCompanyNumber(footer('Company No. 0123 4567'), '01234567'),
    ).toBe(true);
  });

  test('a phone number with the same digits is not the number', () => {
    expect(
      deps.hasCompanyNumber(footer('Tel: 020 0123 4567'), '01234567'),
    ).toBe(false);
  });

  test('without an officer lookup the officer arm is never re-read', () => {
    expect(deps.officers).toBeUndefined();
    const officers = async () => [];
    expect(makeSweepDeps(sql, () => {}, officers).officers).toBe(officers);
    expect(calls).toEqual([]);
  });

  test('without a renderer no page is read in a browser; with one, the sweep reads what it rendered', async () => {
    expect(deps.renderPage).toBeUndefined();
    let closed = 0;
    const rendered = makeSweepDeps(sql, () => {}, undefined, {
      visit: () => ({
        render: async (url) => ({
          ok: true,
          url: `${url}home`,
          status: 200,
          html: '<p>Rendered</p>',
          attempts: 1,
          attemptedUrl: url,
        }),
        close: async () => {
          closed += 1;
        },
      }),
    });
    expect(await rendered.renderPage?.('https://qmx.co.uk/')).toEqual({
      ok: true,
      url: 'https://qmx.co.uk/home',
      html: '<p>Rendered</p>',
      attemptedUrl: 'https://qmx.co.uk/',
    });
    expect(closed).toBe(1);
    expect(calls).toEqual([]);
  });

  test('a selection reaches the row query; without one the pass takes every row', async () => {
    const narrowed = makeFakeSql();
    await makeSweepDeps(narrowed.sql, () => {}, undefined, undefined, {
      status: 'unreachable',
    }).selectRows(5);
    expect(narrowed.calls[0].params).toContain('unreachable');
    const whole = makeFakeSql();
    await makeSweepDeps(whole.sql, () => {}).selectRows(5);
    expect(whole.calls[0].params).not.toContain('unreachable');
  });

  test('without a held-request count no row is ever left unread; with one, the sweep reads it', () => {
    expect(deps.heldRequests).toBeUndefined();
    const heldRequests = () => 2;
    expect(
      makeSweepDeps(
        sql,
        () => {},
        undefined,
        undefined,
        undefined,
        heldRequests,
      ).heldRequests,
    ).toBe(heldRequests);
  });

  test('a challenge the fetcher read reaches the sweep, and a plain refusal is not one', async () => {
    const refusing = (challenged?: true) =>
      makeSweepDeps(sql, () => {}, undefined, {
        visit: () => ({
          render: async (url) => ({
            ok: false as const,
            reason: 'http_error' as const,
            status: 403,
            ...(challenged && { challenged }),
            attempts: 1,
            attemptedUrl: url,
          }),
          close: async () => {},
        }),
      });
    expect(await refusing(true).renderPage?.('https://qmx.co.uk/')).toEqual({
      ok: false,
      reason: 'http_error',
      attemptedUrl: 'https://qmx.co.uk/',
      status: 403,
      challenged: true,
    });
    expect(await refusing().renderPage?.('https://qmx.co.uk/')).toMatchObject({
      status: 403,
      challenged: false,
    });
  });

  test('whose robots ban it was reaches the sweep', async () => {
    const closed = (ownBan?: true) =>
      makeSweepDeps(sql, () => {}, undefined, {
        visit: () => ({
          render: async (url) => ({
            ok: false as const,
            reason: 'blocked_by_robots' as const,
            ...(ownBan && { ownBan }),
            attempts: 1,
            attemptedUrl: url,
          }),
          close: async () => {},
        }),
      });
    const url = 'https://www.example.co.uk/';
    expect(await closed(true).renderPage?.(url)).toMatchObject({
      reason: 'blocked_by_robots',
      ownBan: true,
    });
    expect(await closed().renderPage?.(url)).not.toMatchObject({
      ownBan: true,
    });
  });

  test('the postcode check matches the registered office', () => {
    expect(
      deps.hasPostcode('<p>Unit 4, Winchester SO22 5AZ</p>', 'SO22 5AZ'),
    ).toBe(true);
    expect(deps.hasPostcode('<p>Unit 4, Winchester</p>', 'SO22 5AZ')).toBe(
      false,
    );
  });
});
