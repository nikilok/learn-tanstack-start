import { describe, expect, test } from 'bun:test';

import { MAX_CANDIDATES, siteOrigins } from './discover';
import { SEARCH_FAILURE_STREAK, type SearchResult } from './discover-sweep';
import {
  asRewalkRow,
  type Merged,
  mergeResults,
  searchAgain,
  type SearchedRow,
  type SecondSearchConfig,
  type SecondSearchDeps,
  type SecondSearchRow,
  sliceDrained,
  storedClass,
  takeKept,
} from './second-search';

const NONE = new Set<string>();

const row = (over: Partial<SecondSearchRow> = {}): SecondSearchRow => ({
  companyNumber: '03260168',
  companyName: 'ACME WIDGETS LIMITED',
  sponsorNames: ['Acme Widgets Ltd'],
  town: 'Leeds',
  postcode: 'LS1 4AP',
  registerTowns: ['Leeds'],
  locality: 'Leeds',
  candidates: ['https://northern-supplies.example/about'],
  rejectedSites: [],
  ...over,
});

describe('storedClass', () => {
  test('a row with no stored result, or only directories, has no usable result', () => {
    expect(storedClass(row({ candidates: [] }), NONE)).toBe('no_usable_result');
    expect(
      storedClass(
        row({
          candidates: [
            'https://www.linkedin.com/company/acme-widgets',
            'https://listings.example/acme-widgets',
          ],
        }),
        new Set(['listings.example']),
      ),
    ).toBe('no_usable_result');
  });

  test('usable results on domains that do not carry the name leave the row unnamed', () => {
    expect(storedClass(row(), NONE)).toBe('none_names_company');
  });

  test('one usable result on a domain carrying the name is enough', () => {
    expect(
      storedClass(
        row({
          candidates: [
            'https://northern-supplies.example/about',
            'https://www.acmewidgets.example/contact',
          ],
        }),
        NONE,
      ),
    ).toBe('named');
  });

  test("a domain carrying the register's trading name names the company", () => {
    const traded = row({
      sponsorNames: ['Acme Widgets Ltd T/A Brightside Dental'],
      candidates: ['https://brightsidedental.example/'],
    });
    expect(storedClass(traded, NONE)).toBe('named');
    expect(storedClass({ ...traded, sponsorNames: [] }, NONE)).toBe(
      'none_names_company',
    );
  });

  test('a crowded host carrying the name is a directory, not a naming result', () => {
    expect(
      storedClass(
        row({ candidates: ['https://acmewidgets.listings.example/'] }),
        new Set(['acmewidgets.listings.example']),
      ),
    ).toBe('no_usable_result');
  });
});

describe('takeKept', () => {
  /** A reader over `total` numbered rows that records each page asked for. */
  const reader = (total: number) => {
    const asked: [number, number][] = [];
    const readPage = async (offset: number, limit: number) => {
      asked.push([offset, limit]);
      return Array.from(
        { length: Math.max(0, Math.min(limit, total - offset)) },
        (_, i) => offset + i,
      );
    };
    return { asked, readPage };
  };
  const even = (n: number) => n % 2 === 0;

  test('reads on until enough rows are kept, never past them', async () => {
    const { asked, readPage } = reader(100);
    expect(await takeKept(readPage, even, 5, 4)).toEqual([0, 2, 4, 6, 8]);
    expect(asked).toEqual([
      [0, 4],
      [4, 4],
      [8, 4],
    ]);
  });

  test('stops at the end of the set with what it found', async () => {
    const { asked, readPage } = reader(6);
    expect(await takeKept(readPage, even, 50, 4)).toEqual([0, 2, 4]);
    // The short page is the last one: nothing is asked for past it.
    expect(asked).toEqual([
      [0, 4],
      [4, 4],
    ]);
  });

  test('wanting nothing reads nothing', async () => {
    const { asked, readPage } = reader(10);
    expect(await takeKept(readPage, even, 0, 4)).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe('mergeResults', () => {
  const stored = [
    'https://northern-supplies.example/about',
    'https://www.linkedin.com/company/acme-widgets',
    'https://old-site.example/',
  ];

  test('new sites go ahead of the stored results, which keep their order', () => {
    const merged = mergeResults(
      [['https://acmewidgets.example/contact', 'https://third.example/']],
      stored,
      NONE,
    );
    expect(merged.candidates).toEqual([
      'https://acmewidgets.example/contact',
      'https://third.example/',
      ...stored,
    ]);
    expect(merged.newSites).toEqual([
      'https://acmewidgets.example',
      'https://third.example',
    ]);
  });

  test('a site the row already holds is not moved ahead, whatever its www or scheme', () => {
    // A walk has read it: moved up, it would take a place from a new site.
    const merged = mergeResults(
      [
        [
          'https://www.northern-supplies.example/contact',
          'http://old-site.example/team',
          'https://acmewidgets.example/',
        ],
      ],
      stored,
      NONE,
    );
    expect(merged.candidates).toEqual([
      'https://acmewidgets.example/',
      ...stored,
    ]);
    expect(merged.newSites).toEqual(['https://acmewidgets.example']);
  });

  test('a new directory is kept among the results and is no new site', () => {
    const merged = mergeResults(
      [
        [
          'https://listings.example/acme-widgets',
          'https://www.endole.co.uk/company/03260168',
        ],
      ],
      stored,
      new Set(['listings.example']),
    );
    expect(merged.newSites).toEqual([]);
    expect(merged.candidates).toEqual([
      'https://listings.example/acme-widgets',
      'https://www.endole.co.uk/company/03260168',
      ...stored,
    ]);
  });

  test('two queries take turns, the first leading, so it holds three of the five places a walk reads', () => {
    const first = ['a1', 'a2', 'a3', 'a4'].map((s) => `https://${s}.example/`);
    const second = ['b1', 'b2', 'b3', 'b4'].map((s) => `https://${s}.example/`);
    const merged = mergeResults([first, second], stored, NONE);
    expect(merged.newSites.slice(0, MAX_CANDIDATES)).toEqual([
      'https://a1.example',
      'https://b1.example',
      'https://a2.example',
      'https://b2.example',
      'https://a3.example',
    ]);
  });

  test("a query's directories cost it no turn", () => {
    // By raw rank the first query's sites would trail its two directories.
    const merged = mergeResults(
      [
        [
          'https://www.endole.co.uk/company/03260168',
          'https://www.linkedin.com/company/acme',
          'https://a1.example/',
          'https://a2.example/',
        ],
        ['https://b1.example/', 'https://b2.example/', 'https://b3.example/'],
      ],
      stored,
      NONE,
    );
    expect(merged.newSites).toEqual([
      'https://a1.example',
      'https://b1.example',
      'https://a2.example',
      'https://b2.example',
      'https://b3.example',
    ]);
  });

  test('a site both queries found takes one place and costs the second no turn', () => {
    const merged = mergeResults(
      [
        ['https://shared.example/', 'https://a2.example/'],
        ['https://www.shared.example/about', 'https://b2.example/'],
      ],
      stored,
      NONE,
    );
    expect(merged.newSites).toEqual([
      'https://shared.example',
      'https://b2.example',
      'https://a2.example',
    ]);
  });

  test('a walk reads the new sites first, in the order reported', () => {
    const crowded = new Set(['listings.example']);
    const merged = mergeResults(
      [
        [
          'https://listings.example/acme',
          'https://a1.example/deep/page',
          'https://a1.example/',
          'https://a2.example/',
        ],
        ['https://b1.example/', 'https://www.a1.example/contact'],
      ],
      stored,
      crowded,
    );
    expect(
      siteOrigins(merged.candidates, crowded).slice(0, merged.newSites.length),
    ).toEqual(merged.newSites);
    expect(merged.newSites).toEqual([
      'https://a1.example',
      'https://b1.example',
      'https://a2.example',
    ]);
  });

  test('no URL is stored twice, and every result on a new site is kept', () => {
    const merged = mergeResults(
      [
        ['https://a1.example/', 'https://a1.example/contact'],
        ['https://a1.example/', 'https://a1.example/about'],
      ],
      [...stored, stored[0]],
      NONE,
    );
    expect(merged.candidates).toEqual([
      'https://a1.example/',
      'https://a1.example/contact',
      'https://a1.example/about',
      ...stored,
    ]);
  });

  test('results that are not web pages are dropped', () => {
    const merged = mergeResults(
      [['not a url', 'mailto:info@acmewidgets.example', 'ftp://a1.example/']],
      stored,
      NONE,
    );
    expect(merged).toEqual({
      candidates: stored,
      newSites: [],
      rejectedResults: 0,
    });
  });

  test('a search that returned nothing leaves the stored results as they were', () => {
    expect(mergeResults([[], []], stored, NONE)).toEqual({
      candidates: stored,
      newSites: [],
      rejectedResults: 0,
    });
  });

  test('a result on a site rejected for the company is never banked again', () => {
    // A rejection strips the site from the stored results, so to the merge it
    // would be a new site, first in line for the walk that chose it before.
    const merged = mergeResults(
      [
        [
          'https://www.club-trust.example/about',
          'https://shop.club-trust.example/kit',
          'https://acmewidgets.example/',
        ],
        ['http://club-trust.example/'],
      ],
      stored,
      NONE,
      ['club-trust.example'],
    );
    expect(merged).toEqual({
      candidates: ['https://acmewidgets.example/', ...stored],
      newSites: ['https://acmewidgets.example'],
      rejectedResults: 3,
    });
  });

  test('only the rejected site and its subdomains are left out', () => {
    const merged = mergeResults(
      [['https://notclub-trust.example/', 'https://club-trust.example.other/']],
      stored,
      NONE,
      ['club-trust.example'],
    );
    expect(merged.newSites).toEqual([
      'https://notclub-trust.example',
      'https://club-trust.example.other',
    ]);
    expect(merged.rejectedResults).toBe(0);
  });
});

describe('asRewalkRow', () => {
  test('is the none row the re-walk settles, holding the merged results', () => {
    const merged: Merged = {
      candidates: ['https://a1.example/', 'https://old.example/'],
      newSites: ['https://a1.example'],
      rejectedResults: 0,
    };
    expect(asRewalkRow(row(), merged)).toEqual({
      companyNumber: '03260168',
      companyName: 'ACME WIDGETS LIMITED',
      sponsorNames: ['Acme Widgets Ltd'],
      postcode: 'LS1 4AP',
      registerTowns: ['Leeds'],
      locality: 'Leeds',
      evidence: 'none',
      source: 'search',
      url: null,
      candidates: merged.candidates,
      walkAttempts: 0,
    });
  });
});

const config = (
  over: Partial<SecondSearchConfig> = {},
): SecondSearchConfig => ({
  maxRows: 10,
  maxSearches: 100,
  delayMs: 0,
  dryRun: false,
  ...over,
});

/** A company with a trading name: two queries. */
const traded = (companyNumber: string): SecondSearchRow =>
  row({
    companyNumber,
    sponsorNames: ['Acme Widgets Ltd T/A Brightside Dental'],
  });

type Harness = {
  deps: SecondSearchDeps;
  asked: string[];
  banked: { companyNumber: string; merged: Merged }[];
  searched: SearchedRow[];
  sleeps: number[];
  logs: string[];
};

function harness(
  over: Partial<SecondSearchDeps> & {
    rows?: SecondSearchRow[];
    results?: SearchResult[];
  } = {},
): Harness {
  const asked: string[] = [];
  const banked: Harness['banked'] = [];
  const searched: SearchedRow[] = [];
  const sleeps: number[] = [];
  const logs: string[] = [];
  const results = over.results ?? [
    { ok: true, urls: ['https://acmewidgets.example/'] },
  ];
  const deps: SecondSearchDeps = {
    selectRows: async () => over.rows ?? [row()],
    crowdedHosts: NONE,
    search: async (query) => {
      asked.push(query);
      // The results given, in turn; the last repeats.
      return results[Math.min(asked.length, results.length) - 1];
    },
    bank: async (r, merged) => {
      banked.push({ companyNumber: r.companyNumber, merged });
      return true;
    },
    onSearched: (result) => searched.push(result),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: (message) => logs.push(message),
    ...over,
  };
  return { deps, asked, banked, searched, sleeps, logs };
}

describe('searchAgain', () => {
  test('asks the reworded queries and stores the merged results', async () => {
    const h = harness({ rows: [traded('03260168')] });
    const summary = await searchAgain(config(), h.deps);
    expect(h.asked).toEqual([
      'Brightside Dental Leeds',
      '"ACME WIDGETS LIMITED"',
    ]);
    expect(h.banked).toHaveLength(1);
    expect(h.banked[0].merged.candidates).toEqual([
      'https://acmewidgets.example/',
      'https://northern-supplies.example/about',
    ]);
    expect(summary).toMatchObject({
      selected: 1,
      processed: 1,
      searched: 2,
      asked: { register_name: 1, register_town: 0, quoted_name: 1 },
      withNewSite: 1,
      nothingNew: 0,
      newSites: 1,
      banked: 1,
      stoppedEarly: false,
    });
  });

  test('a row whose search adds no usable site is stored all the same, and counted apart', async () => {
    // Stored, so its credit is never spent again; the store leaves its walk alone.
    const h = harness({
      results: [{ ok: true, urls: ['https://www.endole.co.uk/company/1'] }],
    });
    const summary = await searchAgain(config(), h.deps);
    expect(h.banked).toHaveLength(1);
    expect(h.banked[0].merged.newSites).toEqual([]);
    expect(summary).toMatchObject({ withNewSite: 0, nothingNew: 1, banked: 1 });
  });

  test('a site rejected for the company is left out of what is stored, and counted', async () => {
    const h = harness({
      rows: [row({ rejectedSites: ['club-trust.example'] })],
      results: [
        {
          ok: true,
          urls: [
            'https://www.club-trust.example/',
            'https://acmewidgets.example/',
          ],
        },
      ],
    });
    const summary = await searchAgain(config(), h.deps);
    expect(h.banked[0].merged.candidates).toEqual([
      'https://acmewidgets.example/',
      'https://northern-supplies.example/about',
    ]);
    expect(summary).toMatchObject({ rejectedResults: 1, newSites: 1 });
  });

  test('a row is stored only when every one of its queries was answered', async () => {
    // Stamped on half an answer, the query that failed would never be asked.
    const h = harness({
      rows: [traded('03260168'), row({ companyNumber: '03260169' })],
      results: [
        { ok: true, urls: ['https://acmewidgets.example/'] },
        { ok: false, reason: 'network' },
        { ok: true, urls: ['https://acmewidgets.example/'] },
      ],
    });
    const summary = await searchAgain(config(), h.deps);
    expect(h.banked.map((b) => b.companyNumber)).toEqual(['03260169']);
    expect(summary).toMatchObject({
      processed: 2,
      searched: 2,
      errored: 1,
      creditsLost: 1,
      banked: 1,
    });
  });

  test('a company is started only when all its queries fit in the budget', async () => {
    const h = harness({
      rows: [traded('03260168'), traded('03260169')],
    });
    const summary = await searchAgain(config({ maxSearches: 3 }), h.deps);
    // Two of three spent: the second company's two queries do not fit.
    expect(h.asked).toHaveLength(2);
    expect(summary).toMatchObject({
      processed: 1,
      searched: 2,
      stoppedEarly: 'budget',
    });
  });

  test('a ceiling of nothing searches nothing', async () => {
    const h = harness({ rows: [row(), traded('03260169')] });
    const summary = await searchAgain(config({ maxSearches: 0 }), h.deps);
    expect(h.asked).toEqual([]);
    expect(h.banked).toEqual([]);
    expect(summary).toMatchObject({
      processed: 0,
      searched: 0,
      stoppedEarly: 'budget',
    });
  });

  test('an exhausted balance stops the run at once', async () => {
    const h = harness({
      rows: [traded('03260168'), row({ companyNumber: '03260169' })],
      results: [
        { ok: true, urls: [] },
        { ok: false, reason: 'out_of_credits' },
      ],
    });
    const summary = await searchAgain(config(), h.deps);
    expect(h.asked).toHaveLength(2);
    expect(h.banked).toEqual([]);
    expect(summary).toMatchObject({
      searched: 1,
      creditsLost: 1,
      stoppedEarly: 'out_of_credits',
    });
  });

  test('searches that keep failing stop the run', async () => {
    const rows = Array.from({ length: SEARCH_FAILURE_STREAK + 5 }, (_, i) =>
      row({ companyNumber: String(i).padStart(8, '0') }),
    );
    const h = harness({ rows, results: [{ ok: false, reason: 'http' }] });
    const summary = await searchAgain(config({ maxRows: 50 }), h.deps);
    expect(h.asked).toHaveLength(SEARCH_FAILURE_STREAK);
    expect(summary.stoppedEarly).toBe('search_failing');
    expect(summary.errored).toBe(SEARCH_FAILURE_STREAK - 1);
  });

  test('an answered search ends a run of failures', async () => {
    const rows = Array.from({ length: SEARCH_FAILURE_STREAK * 2 }, (_, i) =>
      row({ companyNumber: String(i).padStart(8, '0') }),
    );
    let calls = 0;
    const h = harness({
      rows,
      search: async (): Promise<SearchResult> => {
        calls += 1;
        // One answer in every four: never ten failures in a row.
        return calls % 4 === 0
          ? { ok: true, urls: [] }
          : { ok: false, reason: 'rate_limit' };
      },
    });
    const summary = await searchAgain(config({ maxRows: 50 }), h.deps);
    expect(summary.stoppedEarly).toBe(false);
    expect(summary.processed).toBe(rows.length);
  });

  test('a billed answer that could not be used is a credit spent and lost', async () => {
    const h = harness({
      results: [{ ok: false, reason: 'malformed', charged: true }],
    });
    const summary = await searchAgain(config(), h.deps);
    expect(h.banked).toEqual([]);
    expect(summary).toMatchObject({ searched: 1, creditsLost: 1, errored: 1 });
  });

  test('a dry run searches and merges and stores nothing', async () => {
    const h = harness();
    const summary = await searchAgain(config({ dryRun: true }), h.deps);
    expect(h.banked).toEqual([]);
    expect(summary).toMatchObject({ searched: 1, withNewSite: 1, banked: 0 });
    expect(h.searched).toHaveLength(1);
    expect(h.searched[0].queries).toEqual([
      {
        kind: 'quoted_name',
        query: '"ACME WIDGETS LIMITED"',
        urls: ['https://acmewidgets.example/'],
      },
    ]);
    expect(h.searched[0].merged.newSites).toEqual([
      'https://acmewidgets.example',
    ]);
  });

  test('a row that changed after it was read is counted, not stored', async () => {
    const h = harness({ bank: async () => false });
    const summary = await searchAgain(config(), h.deps);
    expect(summary).toMatchObject({
      unpersisted: 1,
      banked: 0,
      withNewSite: 0,
      // Its one search was paid for and is kept nowhere.
      searched: 1,
      creditsLost: 1,
    });
    expect(h.searched).toEqual([]);
  });

  test('a store that fails is tried once more before its credits are given up', async () => {
    let attempts = 0;
    const once = harness({
      bank: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('socket hang up');
        return true;
      },
    });
    expect(await searchAgain(config(), once.deps)).toMatchObject({
      banked: 1,
      errored: 0,
      creditsLost: 0,
    });
    const never = harness({
      bank: async () => {
        throw new Error('insert failed for https://acmewidgets.example/');
      },
    });
    expect(await searchAgain(config(), never.deps)).toMatchObject({
      banked: 0,
      errored: 1,
      creditsLost: 1,
    });
    // The reason only: an error's message can quote what it was storing.
    expect(never.logs.join('\n')).not.toContain('acmewidgets');
    expect(never.logs.join('\n')).toContain('Error');
  });

  test('a name too thin to search costs nothing', async () => {
    const h = harness({ rows: [row({ companyName: 'LIMITED' })] });
    const summary = await searchAgain(config(), h.deps);
    expect(h.asked).toEqual([]);
    expect(summary).toMatchObject({
      processed: 1,
      unsearchable: 1,
      searched: 0,
    });
  });

  test('waits between searches, within a company and between companies', async () => {
    const h = harness({ rows: [traded('03260168'), traded('03260169')] });
    await searchAgain(config({ delayMs: 400 }), h.deps);
    // Four searches, three gaps.
    expect(h.sleeps).toEqual([400, 400, 400]);
  });

  test('the heartbeat carries counts and never a company or an address', async () => {
    const rows = Array.from({ length: 100 }, (_, i) =>
      row({ companyNumber: `9${String(i).padStart(7, '0')}` }),
    );
    const h = harness({ rows });
    await searchAgain(config({ maxRows: 100, maxSearches: 500 }), h.deps);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toMatch(
      /^ {2}100\/100: \d+ searched, \d+ with a new site$/,
    );
  });
});

describe('sliceDrained', () => {
  /** Run the loop over two companies and say whether it left the slice drained, having asked for `maxRows`. */
  const drainedAfter = async (
    over: Parameters<typeof harness>[0],
    maxRows = 10,
    maxSearches = 100,
  ) => {
    const rows = [row(), row({ companyNumber: '03260169' })];
    const h = harness({ rows, ...over });
    const summary = await searchAgain(config({ maxRows, maxSearches }), h.deps);
    return sliceDrained(summary, maxRows);
  };

  test('a run that took fewer rows than it asked for, and stored them all, drained its slice', async () => {
    expect(await drainedAfter({})).toBe(true);
  });

  test('a run that took all it asked for may have left more behind', async () => {
    expect(await drainedAfter({}, 2)).toBe(false);
  });

  test('a row the run reached and did not store is still to be searched', async () => {
    // Each was read as drained while it counted rows reached and rows failed.
    const lastRowOutOfCredits: SearchResult[] = [
      { ok: true, urls: [] },
      { ok: false, reason: 'out_of_credits' },
    ];
    expect(await drainedAfter({ results: lastRowOutOfCredits })).toBe(false);
    expect(await drainedAfter({ bank: async () => false })).toBe(false);
    const lastSearchFailed: SearchResult[] = [
      { ok: true, urls: [] },
      { ok: false, reason: 'network' },
    ];
    expect(await drainedAfter({ results: lastSearchFailed })).toBe(false);
  });

  test('a run stopped by its budget has not drained its slice', async () => {
    expect(await drainedAfter({}, 10, 1)).toBe(false);
  });

  test('a name too thin to search cannot hold a slice open: no run will ever store it', async () => {
    const rows = [
      row(),
      row({ companyNumber: '03260169', companyName: 'LTD' }),
    ];
    expect(await drainedAfter({ rows })).toBe(true);
  });
});
