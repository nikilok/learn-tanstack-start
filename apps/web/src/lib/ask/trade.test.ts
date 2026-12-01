import { describe, expect, test } from 'bun:test';

import {
  askTrade,
  parseTrade,
  TRADE_LISTING_MAX,
  tradeCopy,
  tradeListingParams,
} from './trade';

const WEAPONS = 'Manufacture of weapons and ammunition';

describe('tradeListingParams', () => {
  test('"show me companies that make guns": the listing is the trade’s codes alone', () => {
    expect(tradeListingParams({}, {}, ['25400'])).toEqual({ sic: '25400' });
  });

  test('the question’s filters stay over the base, as its answer applies them; the trade’s codes replace a sector, an industry and codes set by hand', () => {
    expect(
      tradeListingParams(
        { route: 'Skilled Worker', sic: '62012', industry: 'software' },
        { location: 'Leeds', sicSection: 'C' },
        ['21200', '21100'],
      ),
    ).toEqual({
      route: 'Skilled Worker',
      location: 'Leeds',
      sic: '21200,21100',
    });
  });
});

describe('askTrade', () => {
  test('the surest class labels the trade, and the others are counted', () => {
    expect(askTrade([WEAPONS], 5, { sic: '25400' })).toEqual({
      label: WEAPONS,
      more: 0,
      count: 5,
      params: { sic: '25400' },
    });
    expect(
      askTrade(['A', 'B', 'C'], 12, { sic: '10000,20000,30000' }),
    ).toMatchObject({ label: 'A', more: 2, count: 12 });
  });

  test('nothing to link: no class named, nobody listed, or a class too broad to read through', () => {
    expect(askTrade([], 5, { sic: '25400' })).toBeNull();
    expect(askTrade([WEAPONS], 0, { sic: '25400' })).toBeNull();
    expect(
      askTrade([WEAPONS], TRADE_LISTING_MAX, { sic: '25400' }),
    ).not.toBeNull();
    expect(
      askTrade([WEAPONS], TRADE_LISTING_MAX + 1, { sic: '25400' }),
    ).toBeNull();
  });
});

describe('parseTrade', () => {
  const trade = {
    label: WEAPONS,
    more: 0,
    count: 5,
    params: { sic: '25400' },
  };

  test('a trade comes back as it was kept, its filter set through the registry', () => {
    expect(parseTrade(trade)).toEqual(trade);
    expect(
      parseTrade({ ...trade, params: { sic: '25400', bogus: 'x' } }),
    ).toEqual(trade);
  });

  test('anything else is no trade: a wrong shape, a count out of range, a set without the trade’s codes', () => {
    expect(parseTrade(null)).toBeNull();
    expect(parseTrade(undefined)).toBeNull();
    expect(parseTrade('trade')).toBeNull();
    expect(parseTrade({ ...trade, label: '' })).toBeNull();
    expect(parseTrade({ ...trade, label: 'x'.repeat(201) })).toBeNull();
    expect(parseTrade({ ...trade, count: 0 })).toBeNull();
    expect(parseTrade({ ...trade, count: 2.5 })).toBeNull();
    expect(parseTrade({ ...trade, count: TRADE_LISTING_MAX + 1 })).toBeNull();
    expect(parseTrade({ ...trade, more: 3 })).toBeNull();
    expect(parseTrade({ ...trade, more: -1 })).toBeNull();
    expect(parseTrade({ ...trade, params: null })).toBeNull();
    expect(parseTrade({ ...trade, params: [] })).toBeNull();
    expect(parseTrade({ ...trade, params: { location: 'Leeds' } })).toBeNull();
  });
});

describe('tradeCopy', () => {
  test('says what the register says, and how many the link lists', () => {
    expect(
      tradeCopy({
        label: WEAPONS,
        more: 0,
        count: 5,
        params: { sic: '25400' },
      }),
    ).toEqual({
      text: `5 sponsors are registered at Companies House under “${WEAPONS}”.`,
      action: 'See all 5',
    });
  });

  test('one sponsor reads as one', () => {
    expect(
      tradeCopy({
        label: WEAPONS,
        more: 0,
        count: 1,
        params: { sic: '25400' },
      }),
    ).toEqual({
      text: `1 sponsor is registered at Companies House under “${WEAPONS}”.`,
      action: 'See it',
    });
  });

  test('further classes are counted, and a count under other filters says so', () => {
    expect(
      tradeCopy({
        label: 'A',
        more: 1,
        count: 12,
        params: { sic: '10000,20000' },
      }).text,
    ).toBe(
      '12 sponsors are registered at Companies House under “A” and 1 related class.',
    );
    expect(
      tradeCopy({
        label: 'A',
        more: 2,
        count: 3,
        params: { sic: '10000,20000,30000', location: 'Leeds' },
      }).text,
    ).toBe(
      '3 sponsors within your filters are registered at Companies House under “A” and 2 related classes.',
    );
  });

  test('an order set by hand is no filter: the same sponsors are listed, so the count is not said to be within any', () => {
    expect(
      tradeCopy({
        label: WEAPONS,
        more: 0,
        count: 5,
        params: { sic: '25400', sort: 'name', order: 'desc' },
      }).text,
    ).toBe(`5 sponsors are registered at Companies House under “${WEAPONS}”.`);
  });
});
