import { describe, expect, test } from 'bun:test';

import {
  buildQuery,
  type CandidateProbe,
  candidateOrigins,
  decideFromCandidates,
  MAX_CANDIDATES,
  type SearchedCompany,
  secondQueries,
  siteOrigins,
} from './discover';

const probe = (over: Partial<CandidateProbe> = {}): CandidateProbe => ({
  url: 'https://example.co.uk',
  evidenceUrl: null,
  crnFound: false,
  postcodeFound: false,
  onAggregator: false,
  parked: false,
  ...over,
});

describe('decideFromCandidates', () => {
  test('a registration number wins wherever it appears', () => {
    // The company identifying itself outranks position: a lower-ranked result
    // carrying the number beats a higher-ranked one carrying only an address.
    const outcome = decideFromCandidates([
      probe({
        url: 'https://first.co.uk',
        postcodeFound: true,
        postcodeNamed: true,
      }),
      probe({ url: 'https://second.co.uk', crnFound: true }),
    ]);
    expect(outcome.evidence).toBe('crn_on_page');
    expect(outcome.url).toBe('https://second.co.uk');
    expect(outcome.rank).toBe(2);
  });

  test('otherwise the highest-ranked address match wins', () => {
    const outcome = decideFromCandidates([
      probe({ url: 'https://a.co.uk' }),
      probe({
        url: 'https://b.co.uk',
        postcodeFound: true,
        postcodeNamed: true,
      }),
      probe({
        url: 'https://c.co.uk',
        postcodeFound: true,
        postcodeNamed: true,
      }),
    ]);
    expect(outcome.evidence).toBe('postcode_on_page');
    expect(outcome.url).toBe('https://b.co.uk');
    expect(outcome.rank).toBe(2);
  });

  test('a postcode on a site that never names the company is not proof', () => {
    // Wave 1 of the re-walk: a contractor's site listing its on-site office at
    // the company's premises, and a neighbour in the same business centre.
    const outcome = decideFromCandidates([
      probe({ url: 'https://contractor.co.uk', postcodeFound: true }),
    ]);
    expect(outcome.evidence).toBe('none');
  });

  test('a lower-ranked postcode the site names beats a higher-ranked one it does not', () => {
    const outcome = decideFromCandidates([
      probe({ url: 'https://neighbour.co.uk', postcodeFound: true }),
      probe({
        url: 'https://acme.co.uk',
        postcodeFound: true,
        postcodeNamed: true,
      }),
    ]);
    expect(outcome).toMatchObject({
      url: 'https://acme.co.uk',
      evidence: 'postcode_on_page',
      rank: 2,
    });
  });

  test('finds nothing rather than guessing at the top result', () => {
    // Roughly a third of real company sites carry neither signal. Those are
    // discarded: publishing the first search hit because it was first is
    // exactly the name-matching this pipeline exists to avoid.
    const outcome = decideFromCandidates([probe(), probe(), probe()]);
    expect(outcome).toEqual({
      url: null,
      evidenceUrl: null,
      evidence: 'none',
      rank: null,
    });
  });

  test('a directory listing never wins, even carrying the number', () => {
    // Endole, OpenCorporates and the Companies House service all print the
    // registration number on their listing pages, so the strongest signal
    // fires hardest on exactly the pages that are not the company's website.
    const outcome = decideFromCandidates([
      probe({
        url: 'https://www.endole.co.uk/company/03260168',
        crnFound: true,
        onAggregator: true,
      }),
      probe({
        url: 'https://real.co.uk',
        postcodeFound: true,
        postcodeNamed: true,
      }),
    ]);
    expect(outcome.url).toBe('https://real.co.uk');
    expect(outcome.evidence).toBe('postcode_on_page');
  });

  test('a parked page never wins either', () => {
    const outcome = decideFromCandidates([
      probe({
        url: 'https://parked.co.uk',
        postcodeFound: true,
        postcodeNamed: true,
        parked: true,
      }),
    ]);
    expect(outcome.evidence).toBe('none');
  });

  test('an empty result set is nothing, not a crash', () => {
    expect(decideFromCandidates([])).toEqual({
      url: null,
      evidenceUrl: null,
      evidence: 'none',
      rank: null,
    });
  });
});

describe('MAX_CANDIDATES', () => {
  test('stops where recall stopped improving', () => {
    // Measured: 60.0% at rank 1, 76.0% at 3, 80.7% at 5, and 80.7% at 10.
    // Fetching six through ten costs a second and a half each across 109k
    // companies and finds nothing.
    expect(MAX_CANDIDATES).toBe(5);
  });
});

describe('buildQuery', () => {
  test('drops the legal suffix and appends the town', () => {
    expect(buildQuery('BRENDONCARE FOUNDATION LIMITED', 'Winchester')).toBe(
      'BRENDONCARE FOUNDATION Winchester',
    );
  });

  test('handles a suffix written with full stops', () => {
    expect(buildQuery('ACME CARE C.I.C.', 'Leeds')).toBe('ACME CARE Leeds');
  });

  test('omits the town when we hold none', () => {
    expect(buildQuery('MOSAIC 1898 LTD', '')).toBe('MOSAIC 1898');
    expect(buildQuery('MOSAIC 1898 LTD', '   ')).toBe('MOSAIC 1898');
  });

  test('returns nothing searchable for a name that is only a suffix', () => {
    // Guards the caller: an empty query would burn a credit and return the
    // whole web.
    expect(buildQuery('LIMITED', 'Leeds')).toBe('');
  });
});

describe('secondQueries', () => {
  const company = (over: Partial<SearchedCompany> = {}): SearchedCompany => ({
    companyName: 'ACME WIDGETS LIMITED',
    town: 'Leeds',
    sponsorNames: ['Acme Widgets Ltd'],
    registerTowns: ['LEEDS'],
    ...over,
  });

  test('asks the legal name as an exact phrase when the register adds no name and no town', () => {
    expect(secondQueries(company())).toEqual([
      { kind: 'quoted_name', query: '"ACME WIDGETS LIMITED"' },
    ]);
  });

  test("asks at the register's town where that is another place", () => {
    expect(
      secondQueries(company({ registerTowns: ['Leeds', 'Bradford'] })),
    ).toEqual([{ kind: 'register_town', query: 'ACME WIDGETS Bradford' }]);
  });

  test('a town written another way, or inside the other, is the same place', () => {
    for (const [town, registerTown] of [
      ['St. Albans', 'ST ALBANS'],
      ['Newcastle upon Tyne', 'Newcastle'],
      ['Leeds', 'West Leeds'],
    ]) {
      const [query] = secondQueries(
        company({ town, registerTowns: [registerTown] }),
      );
      expect(query.kind).toBe('quoted_name');
    }
  });

  test('a company with no registered town is asked at the register one', () => {
    // The first query was the name alone, so the town makes a new search.
    expect(secondQueries(company({ town: '' }))).toEqual([
      { kind: 'register_town', query: 'ACME WIDGETS LEEDS' },
    ]);
  });

  test("the register's trading name leads, at the registered town", () => {
    expect(
      secondQueries(
        company({ sponsorNames: ['Acme Widgets Ltd T/A Acme Dental'] }),
      ),
    ).toEqual([
      { kind: 'register_name', query: 'Acme Dental Leeds' },
      { kind: 'quoted_name', query: '"ACME WIDGETS LIMITED"' },
    ]);
  });

  test("the trading name is asked at the register's town where there is one", () => {
    expect(
      secondQueries(
        company({
          sponsorNames: ['Acme Widgets Ltd T/A Acme Dental'],
          registerTowns: ['Bradford'],
        }),
      ),
    ).toEqual([
      { kind: 'register_name', query: 'Acme Dental Bradford' },
      { kind: 'register_town', query: 'ACME WIDGETS Bradford' },
    ]);
  });

  test('a register name that is the registered one reworded buys no query', () => {
    // Spacing, punctuation, the legal form, a leading THE and UK: one search.
    for (const sponsorName of [
      'The Acme-Widgets (UK) Limited',
      'ACMEWIDGETS LTD',
      'Acme Widgets U.K. Ltd.',
      'A.C.M.E. Widgets',
    ]) {
      expect(
        secondQueries(company({ sponsorNames: [sponsorName] })).map(
          (query) => query.kind,
        ),
      ).toEqual(['quoted_name']);
    }
    expect(
      secondQueries(
        company({
          companyName: 'ACME & SONS LIMITED',
          sponsorNames: ['Acme and Sons Ltd'],
        }),
      ).map((query) => query.kind),
    ).toEqual(['quoted_name']);
  });

  test('a register name that differs by a digit is another name', () => {
    expect(
      secondQueries(company({ sponsorNames: ['Acme Widgets 2 Ltd'] }))[0],
    ).toEqual({ kind: 'register_name', query: 'Acme Widgets 2 Leeds' });
  });

  test("the registered name at the register's town is asked once, not twice", () => {
    // The register's own entry would make the same search as the town query.
    expect(
      secondQueries(
        company({
          sponsorNames: ['ACME WIDGETS LTD'],
          registerTowns: ['Bradford'],
        }),
      ),
    ).toEqual([{ kind: 'register_town', query: 'ACME WIDGETS Bradford' }]);
  });

  test('only the first register name that makes a new search is asked', () => {
    const queries = secondQueries(
      company({
        sponsorNames: [
          'Acme Widgets Limited',
          'Acme Widgets Ltd T/A Acme Dental',
          'Acme Widgets Ltd T/A Acme Smiles',
        ],
      }),
    );
    expect(queries).toEqual([
      { kind: 'register_name', query: 'Acme Dental Leeds' },
      { kind: 'quoted_name', query: '"ACME WIDGETS LIMITED"' },
    ]);
  });

  test('a name with no legal form and no town is still asked as an exact phrase', () => {
    // The phrase has the first query's words and is another search all the same;
    // read as the same one, the company would be asked nothing, on every run.
    expect(
      secondQueries(
        company({
          companyName: 'ACME WIDGETS',
          town: '',
          sponsorNames: ['Acme Widgets'],
          registerTowns: [],
        }),
      ),
    ).toEqual([{ kind: 'quoted_name', query: '"ACME WIDGETS"' }]);
  });

  test('a quote in the name cannot end the phrase early', () => {
    expect(
      secondQueries(company({ companyName: 'ACME "WIDGETS" LIMITED' }))[0]
        .query,
    ).toBe('"ACME WIDGETS LIMITED"');
  });

  test('a name too thin for the first query is asked nothing', () => {
    expect(
      secondQueries(
        company({ companyName: 'LIMITED', sponsorNames: ['Acme Dental'] }),
      ),
    ).toEqual([]);
  });
});

describe('candidateOrigins', () => {
  test('reduces deep results to the site they belong to', () => {
    // A search result is usually a deep page, which is neither what a visitor
    // should be sent to nor where a company states who it is.
    expect(
      candidateOrigins([
        'https://www.greeneking.co.uk/our-beers/our-breweries/westgate-brewery',
      ]),
    ).toEqual(['https://www.greeneking.co.uk']);
  });

  test('dedupes, so several results on one site cost one fetch', () => {
    expect(
      candidateOrigins([
        'https://acme.co.uk/about',
        'https://acme.co.uk/contact',
        'https://other.co.uk/x',
      ]),
    ).toEqual(['https://acme.co.uk', 'https://other.co.uk']);
  });

  test('preserves rank order, since rank is the only signal search gave us', () => {
    expect(
      candidateOrigins(['https://b.co.uk/x', 'https://a.co.uk/y']),
    ).toEqual(['https://b.co.uk', 'https://a.co.uk']);
  });

  test('skips unparseable entries rather than throwing', () => {
    expect(candidateOrigins(['not a url', 'https://ok.co.uk/p'])).toEqual([
      'https://ok.co.uk',
    ]);
  });
});

describe('siteOrigins', () => {
  test('directories never take a slot, so the company site behind five of them is reached', () => {
    // Listed hosts and hosts search returns for many companies used to fill
    // the top five, leaving the company's own site at rank six unread.
    const crowded = new Set(['sponsor-list.example', 'company-data.example']);
    const origins = siteOrigins(
      [
        'https://find-and-update.company-information.service.gov.uk/company/03260168',
        'https://sponsor-list.example/company/acme-care',
        'https://www.company-data.example/03260168',
        'https://www.endole.co.uk/company/03260168',
        'https://sponsorsearch.co.uk/company/acme-care',
        'https://www.acme-care.example/contact',
      ],
      crowded,
    );
    expect(origins).toEqual(['https://www.acme-care.example']);
  });

  test('a Google Sites company site keeps its slot though the host is crowded', () => {
    expect(
      siteOrigins(
        ['https://sites.google.com/view/acme-care'],
        new Set(['sites.google.com']),
      ),
    ).toEqual(['https://sites.google.com']);
  });

  test('drops a result with no web origin rather than throwing', () => {
    expect(
      siteOrigins(
        ['mailto:info@acme.co.uk', 'https://real.co.uk/x'],
        new Set(),
      ),
    ).toEqual(['https://real.co.uk']);
  });

  test('keeps rank order among the sites left', () => {
    expect(
      siteOrigins(
        [
          'https://b.co.uk/x',
          'https://linkedin.com/company/a',
          'https://a.co.uk/y',
        ],
        new Set(),
      ),
    ).toEqual(['https://b.co.uk', 'https://a.co.uk']);
  });
});

describe('decideFromCandidates records where the proof was read', () => {
  test('carries the evidence page through, not just the site', () => {
    const outcome = decideFromCandidates([
      probe({
        url: 'https://acme.co.uk',
        evidenceUrl: 'https://acme.co.uk/privacy',
        crnFound: true,
      }),
    ]);
    expect(outcome.url).toBe('https://acme.co.uk');
    expect(outcome.evidenceUrl).toBe('https://acme.co.uk/privacy');
  });
});
