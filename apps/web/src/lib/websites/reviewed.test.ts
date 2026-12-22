import { describe, expect, test } from 'bun:test';

import { MAX_CANDIDATES } from './discover';
import { REVIEWED_URL_EVIDENCE } from './publishable';
import {
  confirmHoldOf,
  confirmRefusalOf,
  holdOf,
  isPageOf,
  linkHolds,
  MIN_READ_CHARS,
  parseConfirmed,
  parseReviewed,
  type ReviewedEntry,
  type ReviewedPage,
  type ReviewedRow,
  refusalOf,
  servedAt,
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
  reviewedUrl: null,
  linkUrl: null,
  rejectedSites: [],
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

  test('drops one served outside an address that has a path', () => {
    const north = `${site}/branches/north`;
    expect(linkHolds(north, pageOf(2_000, `${north}/contact`))).toBe(true);
    for (const served of [
      `${site}/contact`,
      `${site}/branches/south/contact`,
      `${site}/`,
    ]) {
      expect(linkHolds(north, pageOf(2_000, served))).toBe(false);
    }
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

describe('parseConfirmed', () => {
  const branch = `${site}/branches/north`;

  test('takes each address as a row stores it: an origin, a path, or the http form a sweep adopted', () => {
    expect(
      parseConfirmed([
        { companyNumber: '01234567', url: site, fact: 'a director is named' },
        {
          companyNumber: '02222222',
          url: branch,
          linkUrl: `${branch}/contact`,
          fact: 'the branch page gives the registered office',
        },
        {
          companyNumber: '03333333',
          url: 'http://quillmere.co.uk',
          linkUrl: 'http://quillmere.co.uk/en-gb',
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
        companyNumber: '02222222',
        url: branch,
        linkUrl: `${branch}/contact`,
        fact: 'the branch page gives the registered office',
      },
      {
        companyNumber: '03333333',
        url: 'http://quillmere.co.uk',
        linkUrl: 'http://quillmere.co.uk/en-gb',
        fact: 'the owner is the company behind the site',
      },
    ]);
  });

  test('refuses an address no row could hold', () => {
    for (const url of [
      `${site}/`,
      `${branch}/`,
      `${branch}?tab=1`,
      `${branch}#top`,
      'https://WWW.harrowbyjoinery.co.uk',
      'www.harrowbyjoinery.co.uk',
      'ftp://harrowbyjoinery.co.uk',
      'https://www.facebook.com/harrowbyjoinery',
      'https://localhost',
      '',
    ]) {
      expect(
        parseConfirmed([{ companyNumber: '01234567', url, fact: 'a fact' }]),
      ).toBe('entry 1: url must be an address as a row stores it');
    }
  });

  test('a list of sites for empty rows still takes origins alone', () => {
    // The two lists are told apart by the run, never by their shape.
    for (const url of [branch, 'http://quillmere.co.uk']) {
      expect(
        parseReviewed([{ companyNumber: '01234567', url, fact: 'a fact' }]),
      ).toBe(
        'entry 1: url must be a site origin as a row stores it, https://host',
      );
    }
  });

  test('refuses a link that is not a page below the address', () => {
    for (const linkUrl of [
      // Beside the address, not below it: the gate reads a link only below url.
      `${site}/contact`,
      `${site}/branches/northern`,
      `${branch}/`,
      branch,
      'https://www.elsewhere-trading.co.uk/branches/north/contact',
      `${branch}/contact?ref=1`,
    ]) {
      expect(
        parseConfirmed([
          { companyNumber: '01234567', url: branch, linkUrl, fact: 'a fact' },
        ]),
      ).toBe('entry 1: linkUrl must be a page of the site, a path below url');
    }
  });

  test('keeps the rules every list has: one entry a company, a fact for each', () => {
    expect(
      parseConfirmed([
        { companyNumber: '01234567', url: site, fact: 'a fact' },
        { companyNumber: '01234567', url: branch, fact: 'another' },
      ]),
    ).toBe('a company is listed twice');
    expect(
      parseConfirmed([{ companyNumber: '01234567', url: site, fact: ' ' }]),
    ).toBe('entry 1: fact is empty');
    expect(parseConfirmed({ companyNumber: '01234567' })).toBe(
      'the list must be [{ companyNumber, url, linkUrl?, fact }]',
    );
  });
});

describe('isPageOf', () => {
  test('a page is below the address and on its origin', () => {
    expect(isPageOf(site, `${site}/contact`)).toBe(true);
    expect(isPageOf(`${site}/uk`, `${site}/uk/contact`)).toBe(true);
    expect(isPageOf(`${site}/uk`, `${site}/contact`)).toBe(false);
    expect(isPageOf(`${site}/uk`, `${site}/ukraine`)).toBe(false);
    // A host that only begins with the address is another origin.
    expect(isPageOf(site, `${site}.example.com/contact`)).toBe(false);
    expect(isPageOf('not a url', 'not a url/contact')).toBe(false);
  });

  test('a link is written as it resolves: a dot segment would leave the address', () => {
    // `/branches/north/../south` begins with the address and resolves beside it.
    const north = `${site}/branches/north`;
    for (const tail of [
      '/../south/contact',
      '/%2e%2e/south/contact',
      '/%2E%2E/south',
      '/a/../../south',
      '/..\\south',
      '/./contact',
      '/contact/..',
    ]) {
      expect(isPageOf(north, `${north}${tail}`)).toBe(false);
    }
    // On a site's root too: the link is stored and rendered as written.
    expect(isPageOf(site, `${site}/../contact`)).toBe(false);
    for (const tail of ['/contact', '/contact/', '/a/b-c_d/caf%C3%A9']) {
      expect(isPageOf(north, `${north}${tail}`)).toBe(true);
    }
  });

  test('both kinds of list refuse such a link', () => {
    const north = `${site}/branches/north`;
    expect(
      parseConfirmed([
        {
          companyNumber: '01234567',
          url: north,
          linkUrl: `${north}/../south/contact`,
          fact: 'a fact',
        },
      ]),
    ).toBe('entry 1: linkUrl must be a page of the site, a path below url');
    expect(
      parseReviewed([
        {
          companyNumber: '01234567',
          url: site,
          linkUrl: `${site}/en-gb/../../elsewhere`,
          fact: 'a fact',
        },
      ]),
    ).toBe('entry 1: linkUrl must be a page of the site, a path below url');
  });
});

describe('servedAt', () => {
  const north = `${site}/branches/north`;

  test('an address with a path is served at that path or below it', () => {
    for (const served of [
      north,
      `${north}/`,
      `${north}/contact`,
      // The spellings a site may answer under: the www, the scheme, the case.
      'http://harrowbyjoinery.co.uk/branches/north',
      'https://www.harrowbyjoinery.co.uk/Branches/North/',
    ]) {
      expect(servedAt(north, served)).toBe(true);
    }
  });

  test('another page of the same host is not the address', () => {
    // A branch page that now forwards to a sibling, or to the site's home.
    for (const served of [
      `${site}/branches/south`,
      `${site}/branches/northern`,
      `${site}/branches`,
      `${site}/`,
      site,
      'https://www.elsewhere-trading.co.uk/branches/north',
      'not a url',
    ]) {
      expect(servedAt(north, served)).toBe(false);
    }
  });

  test('a port is part of the address: a page on another port is another page', () => {
    // A scheme's own port reads as none, so the scheme may still differ.
    const onPort = 'https://www.harrowbyjoinery.co.uk:8443/branches/north';
    expect(servedAt(onPort, `${onPort}/`)).toBe(true);
    expect(servedAt(onPort, north)).toBe(false);
    expect(servedAt(north, onPort)).toBe(false);
    expect(
      servedAt(onPort, 'https://www.harrowbyjoinery.co.uk:9443/branches/north'),
    ).toBe(false);
    expect(
      servedAt(north, 'https://www.harrowbyjoinery.co.uk:443/branches/north'),
    ).toBe(true);
    expect(
      servedAt(north, 'http://www.harrowbyjoinery.co.uk:80/branches/north'),
    ).toBe(true);
    expect(servedAt(site, 'https://www.harrowbyjoinery.co.uk:8443/')).toBe(
      false,
    );
  });

  test('a site held at its root is served by any page of the site', () => {
    for (const served of [site, `${site}/`, `${site}/home`, `${site}/en-gb/`]) {
      expect(servedAt(site, served)).toBe(true);
      expect(servedAt(`${site}/`, served)).toBe(true);
    }
    expect(servedAt(site, 'https://www.elsewhere-trading.co.uk/')).toBe(false);
  });
});

describe('confirmRefusalOf', () => {
  /** A registry's row holding the site, as a review confirms one. */
  const held = (over: Partial<ReviewedRow> = {}): ReviewedRow =>
    row({
      source: 'cqc',
      status: 'verified',
      evidence: 'registry',
      url: site,
      candidates: null,
      ...over,
    });

  test('admits a verified row at either tier, of an active company, holding the listed site', () => {
    // The tiers the gate's own arm reads: one list for both.
    expect([...REVIEWED_URL_EVIDENCE].sort()).toEqual([
      'postcode_on_page',
      'registry',
    ]);
    for (const evidence of REVIEWED_URL_EVIDENCE) {
      expect(confirmRefusalOf(held({ evidence }), entry())).toBeNull();
    }
    // Whatever found the row: a search row's postcode is confirmed as a registry's is.
    expect(
      confirmRefusalOf(
        held({ source: 'search', evidence: 'postcode_on_page' }),
        entry(),
      ),
    ).toBeNull();
  });

  test('leaves a row at any other tier: it renders on its own proof or not at all', () => {
    for (const evidence of [
      'registry_confirmed',
      'crn_on_page',
      'manual',
      'name_and_place',
      'assessed',
      'reviewed',
      'none',
    ]) {
      expect(confirmRefusalOf(held({ evidence }), entry())).toBe('not_held');
    }
  });

  test('leaves a row that is not verified now', () => {
    for (const status of ['unreachable', 'dead', 'candidate', 'none']) {
      expect(confirmRefusalOf(held({ status }), entry())).toBe('not_held');
    }
  });

  test('leaves a company that is not active, or has no profile', () => {
    for (const companyStatus of ['dissolved', 'liquidation', null]) {
      expect(confirmRefusalOf(held({ companyStatus }), entry())).toBe(
        'inactive',
      );
    }
  });

  test('leaves a row that has moved to another site since the review', () => {
    for (const url of [
      'https://www.elsewhere-trading.co.uk',
      // Another page of the same host is another address: one franchise, not the next.
      `${site}/branches/north`,
      'https://shop.harrowbyjoinery.co.uk',
      null,
    ]) {
      expect(confirmRefusalOf(held({ url }), entry())).toBe('moved');
    }
    expect(
      confirmRefusalOf(
        held({ url: `${site}/branches/north` }),
        entry({ url: `${site}/branches/south` }),
      ),
    ).toBe('moved');
  });

  test('another spelling of the listed site is the same site', () => {
    for (const url of [
      'https://harrowbyjoinery.co.uk',
      'http://www.harrowbyjoinery.co.uk',
      'http://harrowbyjoinery.co.uk',
    ]) {
      expect(confirmRefusalOf(held({ url }), entry())).toBeNull();
    }
    expect(
      confirmRefusalOf(
        held({ url: 'http://harrowbyjoinery.co.uk/branches/north' }),
        entry({ url: `${site}/branches/north` }),
      ),
    ).toBeNull();
  });

  test('leaves a row already confirmed at the address it holds', () => {
    expect(confirmRefusalOf(held({ reviewedUrl: site }), entry())).toBe(
      'confirmed',
    );
    // Confirmed at an earlier spelling: the mark no longer equals url, so it is written again.
    expect(
      confirmRefusalOf(
        held({
          url: 'http://harrowbyjoinery.co.uk',
          reviewedUrl: site,
        }),
        entry(),
      ),
    ).toBeNull();
  });

  test('leaves a site the row keeps as rejected by hand, whatever the review said', () => {
    // A registry's import can put a rejected site back on its row: the mark must not follow it.
    for (const rejectedSites of [
      ['harrowbyjoinery.co.uk'],
      ['elsewhere-trading.co.uk', 'harrowbyjoinery.co.uk'],
    ]) {
      expect(confirmRefusalOf(held({ rejectedSites }), entry())).toBe(
        'rejected',
      );
    }
    // A subdomain's rejection covers that subdomain alone.
    expect(
      confirmRefusalOf(
        held({ rejectedSites: ['shop.harrowbyjoinery.co.uk'] }),
        entry(),
      ),
    ).toBeNull();
    expect(
      confirmRefusalOf(
        held({ rejectedSites: ['elsewhere-trading.co.uk'] }),
        entry(),
      ),
    ).toBeNull();
    // Said before "already confirmed": a mark on a rejected site is not a state to report as done.
    expect(
      confirmRefusalOf(
        held({ rejectedSites: ['harrowbyjoinery.co.uk'], reviewedUrl: site }),
        entry(),
      ),
    ).toBe('rejected');
  });

  test('reads the tier before the company, and the company before the site', () => {
    expect(
      confirmRefusalOf(
        held({ evidence: 'manual', companyStatus: 'dissolved', url: null }),
        entry(),
      ),
    ).toBe('not_held');
    expect(
      confirmRefusalOf(
        held({ companyStatus: 'dissolved', url: null }),
        entry(),
      ),
    ).toBe('inactive');
    expect(
      confirmRefusalOf(
        held({ url: 'https://www.elsewhere-trading.co.uk', reviewedUrl: site }),
        entry(),
      ),
    ).toBe('moved');
  });

  test('needs no host that names the company and no banked result', () => {
    // The rows a review confirms are the ones the host rule holds back.
    const group = 'https://www.quillmere-care.example';
    expect(
      confirmRefusalOf(
        held({ url: group, candidates: null }),
        entry({ url: group }),
      ),
    ).toBeNull();
  });
});

describe('confirmHoldOf', () => {
  const group = 'https://www.quillmere-care.example';

  test('passes a page with real text served from the stored site, whatever its host says of the company', () => {
    expect(
      confirmHoldOf(group, pageOf(MIN_READ_CHARS, `${group}/`)),
    ).toBeNull();
    // Without the www, or on a deeper page: the same site.
    expect(
      confirmHoldOf(
        group,
        pageOf(2_000, 'https://quillmere-care.example/home'),
      ),
    ).toBeNull();
    expect(
      confirmHoldOf(
        `${group}/homes/harrowby`,
        pageOf(2_000, `${group}/homes/harrowby/`),
      ),
    ).toBeNull();
  });

  test('holds a page another site served, even one whose host names the company', () => {
    // The review read the stored site: a forward elsewhere is a page nobody reviewed.
    for (const url of [
      `${site}/`,
      'https://www.quillmere.co.uk/',
      'not a url',
    ]) {
      expect(confirmHoldOf(group, pageOf(2_000, url))).toBe('served_elsewhere');
    }
  });

  test('holds a page a directory served', () => {
    expect(
      confirmHoldOf(
        group,
        pageOf(2_000, 'https://www.yell.com/biz/quillmere-care'),
      ),
    ).toBe('directory');
  });

  test('holds an address whose page is now served at another page of its host', () => {
    // The mark is for the address the row holds: a branch page that forwards
    // to a sibling or to the home page is a page nobody reviewed for it.
    const home = `${group}/homes/harrowby`;
    for (const served of [
      `${group}/homes/quillmere`,
      `${group}/homes`,
      `${group}/`,
    ]) {
      expect(confirmHoldOf(home, pageOf(2_000, served))).toBe(
        'served_elsewhere',
      );
    }
    for (const served of [home, `${home}/`, `${home}/visiting`]) {
      expect(confirmHoldOf(home, pageOf(2_000, served))).toBeNull();
    }
  });

  test('holds a page that did not load, is thin, parked or a bot challenge', () => {
    expect(confirmHoldOf(group, { ok: false })).toBe('unread');
    expect(confirmHoldOf(group, pageOf(MIN_READ_CHARS - 1, `${group}/`))).toBe(
      'thin',
    );
    const body = (text: string): ReviewedPage => ({
      ok: true,
      url: `${group}/`,
      html: `<html><body><p>${text}</p><p>${'x'.repeat(400)}</p></body></html>`,
    });
    expect(confirmHoldOf(group, body('This domain is for sale.'))).toBe(
      'holding_page',
    );
    expect(
      confirmHoldOf(group, body('Just a moment... checking your browser.')),
    ).toBe('unread');
  });
});
