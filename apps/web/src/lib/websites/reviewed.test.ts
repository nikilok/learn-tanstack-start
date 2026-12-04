import { describe, expect, test } from 'bun:test';

import { MAX_CANDIDATES } from './discover';
import {
  holdOf,
  linkHolds,
  MIN_READ_CHARS,
  parseReviewed,
  type ReviewedEntry,
  type ReviewedPage,
  type ReviewedRow,
  refusalOf,
} from './reviewed';

const site = 'https://www.harrowbyjoinery.co.uk';
const NO_CROWDED: ReadonlySet<string> = new Set();

const entry = (over: Partial<ReviewedEntry> = {}): ReviewedEntry => ({
  companyNumber: '01234567',
  url: site,
  linkUrl: null,
  fact: 'the register trading name is on the contact page',
  ...over,
});

const row = (over: Partial<ReviewedRow> = {}): ReviewedRow => ({
  source: 'search',
  status: 'none',
  evidence: 'none',
  url: null,
  candidates: [
    'https://www.harrowbyjoinery.co.uk/about-us',
    'https://www.elsewhere-trading.co.uk/',
  ],
  companyStatus: 'active',
  companyName: 'Harrowby Joinery Ltd',
  sponsorNames: ['Harrowby Joinery Ltd'],
  ...over,
});

/** A page whose visible text is `chars` characters long. */
const pageOf = (chars: number, url = `${site}/`): ReviewedPage => ({
  ok: true,
  url,
  html: `<html><body><p>${'x'.repeat(chars)}</p></body></html>`,
});

describe('parseReviewed', () => {
  test('takes a list of sites, a link page optional', () => {
    expect(
      parseReviewed([
        { companyNumber: '01234567', url: site, fact: 'a director is named' },
        {
          companyNumber: '07654321',
          url: 'https://quillmere.co.uk',
          linkUrl: 'https://quillmere.co.uk/en-gb',
          fact: 'the owner is the company behind the site',
        },
      ]),
    ).toEqual([
      {
        companyNumber: '01234567',
        url: site,
        linkUrl: null,
        fact: 'a director is named',
      },
      {
        companyNumber: '07654321',
        url: 'https://quillmere.co.uk',
        linkUrl: 'https://quillmere.co.uk/en-gb',
        fact: 'the owner is the company behind the site',
      },
    ]);
  });

  test('carries nothing over from the list but its four fields', () => {
    const parsed = parseReviewed([{ ...entry(), reviewer: 'x', note: 'y' }]);
    expect(parsed).toEqual([entry()]);
  });

  test('refuses anything that is not a list of entries', () => {
    const shape = 'the list must be [{ companyNumber, url, linkUrl?, fact }]';
    for (const bad of [
      null,
      {},
      'https://example.co.uk',
      [{ companyNumber: '01234567', url: site }],
      [{ companyNumber: '01234567', fact: 'x' }],
      [{ url: site, fact: 'x' }],
      [{ ...entry(), linkUrl: 3 }],
      [{ ...entry(), companyNumber: 1234567 }],
      [entry(), null],
    ]) {
      expect(parseReviewed(bad)).toBe(shape);
    }
  });

  test('refuses a company listed twice: each write is guarded on one snapshot', () => {
    expect(
      parseReviewed([entry(), entry({ url: 'https://quillmere.co.uk' })]),
    ).toBe('a company is listed twice');
  });

  test('refuses a site that is not an origin as a row stores one', () => {
    for (const url of [
      'http://www.harrowbyjoinery.co.uk',
      'https://www.harrowbyjoinery.co.uk/',
      'https://www.harrowbyjoinery.co.uk/about',
      'https://WWW.HarrowbyJoinery.co.uk',
      'www.harrowbyjoinery.co.uk',
      'https://www.facebook.com',
      'https://localhost',
      'not a url',
      '',
    ]) {
      expect(parseReviewed([entry({ url })])).toBe(
        'entry 1: url must be a site origin as a row stores it, https://host',
      );
    }
  });

  test('refuses a link that is not a page below the site', () => {
    for (const linkUrl of [
      'https://www.elsewhere-trading.co.uk/uk',
      'https://www.harrowbyjoinery.co.uk',
      'https://www.harrowbyjoinery.co.uk/',
      'https://harrowbyjoinery.co.uk/uk',
      'https://www.harrowbyjoinery.co.uk.elsewhere-trading.co.uk/uk',
      'https://www.harrowbyjoinery.co.uk/uk?ref=1',
      'https://www.harrowbyjoinery.co.uk/uk#top',
      'https://www.harrowbyjoinery.co.uk/uk page',
      `https://www.harrowbyjoinery.co.uk/${'a'.repeat(500)}`,
      '',
    ]) {
      expect(parseReviewed([entry({ linkUrl })])).toBe(
        'entry 1: linkUrl must be a page of the site, a path below url',
      );
    }
    expect(
      parseReviewed([entry({ linkUrl: `${site}/locations/harrowby` })]),
    ).toEqual([entry({ linkUrl: `${site}/locations/harrowby` })]);
  });

  test('refuses an entry with no deciding fact', () => {
    for (const fact of ['', '   ', '\n']) {
      expect(parseReviewed([entry({ fact })])).toBe('entry 1: fact is empty');
    }
  });

  test('refuses an empty company number, and names an entry by its place alone', () => {
    expect(parseReviewed([entry({ companyNumber: ' ' })])).toBe(
      'entry 1: companyNumber is empty',
    );
    const why = parseReviewed([
      entry(),
      entry({ companyNumber: '07654321', fact: '' }),
    ]);
    expect(why).toBe('entry 2: fact is empty');
    expect(why).not.toContain('07654321');
  });
});

describe('refusalOf', () => {
  test('admits a banked result on a named host, for an active company whose search row nothing has reached', () => {
    expect(refusalOf(row(), entry(), NO_CROWDED)).toBeNull();
  });

  test('a banked result under another scheme is the same site', () => {
    expect(
      refusalOf(
        row({ candidates: ['http://www.harrowbyjoinery.co.uk/contact'] }),
        entry(),
        NO_CROWDED,
      ),
    ).toBeNull();
  });

  test("leaves a registry's row alone", () => {
    for (const source of ['cqc', 'wikidata', 'manual']) {
      expect(refusalOf(row({ source }), entry(), NO_CROWDED)).toBe(
        'not_search',
      );
    }
  });

  test('leaves a row a site or any evidence has reached', () => {
    for (const reached of [
      { status: 'verified', evidence: 'assessed', url: site },
      { status: 'verified', evidence: 'reviewed', url: site },
      { status: 'verified', evidence: 'postcode_on_page', url: site },
      { status: 'dead', evidence: 'crn_on_page', url: site },
      { status: 'candidate' },
      { status: 'pending' },
      { evidence: 'domain_similarity' },
      { url: 'https://www.elsewhere-trading.co.uk' },
    ]) {
      expect(refusalOf(row(reached), entry(), NO_CROWDED)).toBe('taken');
    }
  });

  test('leaves a company that is not active, or has no profile', () => {
    for (const companyStatus of ['dissolved', 'liquidation', 'Active', null]) {
      expect(refusalOf(row({ companyStatus }), entry(), NO_CROWDED)).toBe(
        'inactive',
      );
    }
  });

  test('refuses a site that is not one of the row’s own banked results', () => {
    for (const candidates of [
      ['https://www.elsewhere-trading.co.uk/'],
      // Another host of the same domain is another stored address.
      ['https://harrowbyjoinery.co.uk/'],
      ['https://shop.harrowbyjoinery.co.uk/'],
      [],
      null,
      'https://www.harrowbyjoinery.co.uk',
      [42, { url: site }],
    ]) {
      expect(refusalOf(row({ candidates }), entry(), NO_CROWDED)).toBe(
        'not_stored',
      );
    }
  });

  test('refuses a banked result past the ones a pass reads', () => {
    const others = Array.from(
      { length: MAX_CANDIDATES },
      (_, i) => `https://www.other-site-${i}.co.uk/`,
    );
    expect(
      refusalOf(
        row({ candidates: [...others, `${site}/`] }),
        entry(),
        NO_CROWDED,
      ),
    ).toBe('not_stored');
    expect(
      refusalOf(
        row({ candidates: [...others.slice(1), `${site}/`] }),
        entry(),
        NO_CROWDED,
      ),
    ).toBeNull();
  });

  test('refuses a banked result on a host discovery treats as a directory', () => {
    expect(refusalOf(row(), entry(), new Set(['harrowbyjoinery.co.uk']))).toBe(
      'not_stored',
    );
  });

  test('refuses a site whose host does not name the company', () => {
    expect(
      refusalOf(
        row(),
        entry({ url: 'https://www.elsewhere-trading.co.uk' }),
        NO_CROWDED,
      ),
    ).toBe('not_named');
    // A register entry's trading name names it too.
    expect(
      refusalOf(
        row({ sponsorNames: ['Harrowby Joinery Ltd t/a Elsewhere Trading'] }),
        entry({ url: 'https://www.elsewhere-trading.co.uk' }),
        NO_CROWDED,
      ),
    ).toBeNull();
  });

  test('reads the row before the site: the first reason that holds is the one given', () => {
    const taken = { status: 'verified', evidence: 'assessed', url: site };
    expect(
      refusalOf(row({ source: 'cqc', ...taken }), entry(), NO_CROWDED),
    ).toBe('not_search');
    expect(
      refusalOf(
        row({ ...taken, companyStatus: 'dissolved' }),
        entry(),
        NO_CROWDED,
      ),
    ).toBe('taken');
    expect(
      refusalOf(
        row({ companyStatus: 'dissolved', candidates: [] }),
        entry(),
        NO_CROWDED,
      ),
    ).toBe('inactive');
    expect(
      refusalOf(
        row({ candidates: [] }),
        entry({ url: 'https://www.elsewhere-trading.co.uk' }),
        NO_CROWDED,
      ),
    ).toBe('not_stored');
  });
});

describe('holdOf', () => {
  const names = row();

  test('passes a homepage with real text, served by a host that names the company', () => {
    expect(holdOf(names, pageOf(MIN_READ_CHARS))).toBeNull();
    expect(
      holdOf(names, pageOf(2_000, 'https://harrowbyjoinery.co.uk/home')),
    ).toBeNull();
  });

  test('holds a homepage that did not load', () => {
    expect(holdOf(names, { ok: false })).toBe('unread');
  });

  test('holds a page with next to no text', () => {
    expect(holdOf(names, pageOf(MIN_READ_CHARS - 1))).toBe('thin');
    expect(holdOf(names, pageOf(0))).toBe('thin');
    // Spaces are not text.
    expect(
      holdOf(names, {
        ok: true,
        url: `${site}/`,
        html: `<html><body><p>${'x '.repeat(160)}</p>${' '.repeat(900)}</body></html>`,
      }),
    ).toBeNull();
    expect(
      holdOf(names, {
        ok: true,
        url: `${site}/`,
        html: `<html><body><p>short</p>${'\n '.repeat(900)}</body></html>`,
      }),
    ).toBe('thin');
  });

  test('holds a page another host served', () => {
    for (const url of ['https://www.elsewhere-trading.co.uk/', 'not a url']) {
      expect(holdOf(names, pageOf(2_000, url))).toBe('served_elsewhere');
    }
  });

  test('holds a page a directory served, as the sweep holds every row on one', () => {
    for (const url of [
      'https://www.yell.com/biz/harrowby-joinery',
      'https://harrowbyjoinery.yell.com/',
    ]) {
      expect(holdOf(names, pageOf(2_000, url))).toBe('directory');
    }
  });

  test('reads a homepage as text from 300 characters', () => {
    // Moving the floor needs a new measurement, not an edit.
    expect(MIN_READ_CHARS).toBe(300);
  });

  test('holds a holding page, a parked one and a bot challenge', () => {
    const body = (text: string): ReviewedPage => ({
      ok: true,
      url: `${site}/`,
      html: `<html><body><h1>Harrowby Joinery Ltd</h1><p>${text}</p><p>${'x'.repeat(400)}</p></body></html>`,
    });
    expect(holdOf(names, body('We have ceased trading.'))).toBe('holding_page');
    expect(holdOf(names, body('This domain is for sale.'))).toBe(
      'holding_page',
    );
    expect(
      holdOf(names, {
        ok: true,
        url: `${site}/`,
        html: `<html><body><p>Just a moment... checking your browser.</p><p>${'x'.repeat(400)}</p></body></html>`,
      }),
    ).toBe('unread');
  });

  test('reads where the page was served before what it says', () => {
    expect(
      holdOf(names, {
        ok: true,
        url: 'https://www.elsewhere-trading.co.uk/',
        html: '<html><body><p>We have ceased trading.</p></body></html>',
      }),
    ).toBe('served_elsewhere');
  });
});

describe('linkHolds', () => {
  const link = `${site}/en-gb`;

  test('keeps a page of the same site that reads as a page', () => {
    expect(linkHolds(site, pageOf(MIN_READ_CHARS, link))).toBe(true);
    // The site, whichever of its hosts answers.
    expect(
      linkHolds(site, pageOf(2_000, 'https://harrowbyjoinery.co.uk/en-gb')),
    ).toBe(true);
  });

  test('drops one that did not load or landed on another site', () => {
    expect(linkHolds(site, { ok: false })).toBe(false);
    expect(
      linkHolds(
        site,
        pageOf(2_000, 'https://www.elsewhere-trading.co.uk/en-gb'),
      ),
    ).toBe(false);
  });

  test('drops one whose text is not a page to link to, as a homepage is held', () => {
    const body = (text: string): ReviewedPage => ({
      ok: true,
      url: link,
      html: `<html><body><p>${text}</p><p>${'x'.repeat(400)}</p></body></html>`,
    });
    // A holding page, a bot challenge, and next to no text.
    expect(linkHolds(site, body('This page is under maintenance.'))).toBe(
      false,
    );
    expect(
      linkHolds(site, body('Just a moment... checking your browser.')),
    ).toBe(false);
    expect(linkHolds(site, pageOf(MIN_READ_CHARS - 1, link))).toBe(false);
    expect(linkHolds(site, body('Our joinery workshop.'))).toBe(true);
  });
});
