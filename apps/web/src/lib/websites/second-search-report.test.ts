import { describe, expect, test } from 'bun:test';

import type { DiscoveryOutcome } from './discover';
import type { RewalkRow } from './rewalk';
import {
  asRewalkRow,
  mergeResults,
  type SearchedRow,
  type SecondSearchRow,
} from './second-search';
import {
  outcomeRecorder,
  type SampleEntry,
  type SampleOutcome,
  sampleEntry,
  tallySample,
} from './second-search-report';

const NONE = new Set<string>();

const row: SecondSearchRow = {
  companyNumber: '03260168',
  companyName: 'ACME WIDGETS LIMITED',
  sponsorNames: ['Acme Widgets Ltd T/A Brightside Dental'],
  town: 'Leeds',
  postcode: 'LS1 4AP',
  registerTowns: ['Leeds'],
  locality: 'Leeds',
  candidates: [
    'https://northern-supplies.example/about',
    'https://www.linkedin.com/company/acme-widgets',
  ],
  rejectedSites: [],
};

/** A searched row from each query's results, merged as the search merges them. */
const searched = (
  byName: string[],
  byPhrase: string[],
  crowded: ReadonlySet<string> = NONE,
): SearchedRow => ({
  row,
  queries: [
    { kind: 'register_name', query: 'Brightside Dental Leeds', urls: byName },
    {
      kind: 'quoted_name',
      query: '"ACME WIDGETS LIMITED"',
      urls: byPhrase,
    },
  ],
  merged: mergeResults([byName, byPhrase], row.candidates, crowded),
});

const PROVED: SampleOutcome = {
  kind: 'proved',
  evidence: 'crn_on_page',
  url: 'https://brightsidedental.example',
  evidenceUrl: 'https://brightsidedental.example/privacy',
};

describe('sampleEntry', () => {
  test("lists each query's usable sites in rank order, marked as stored or new and as naming the company", () => {
    const entry = sampleEntry(
      searched(
        [
          'https://www.endole.co.uk/company/03260168',
          'https://brightsidedental.example/contact',
          'https://www.northern-supplies.example/',
        ],
        ['https://other.example/', 'https://brightsidedental.example/'],
      ),
      NONE,
      PROVED,
    );
    expect(entry.companyNumber).toBe('03260168');
    expect(entry.storedClass).toBe('none_names_company');
    expect(entry.queries).toEqual([
      {
        kind: 'register_name',
        query: 'Brightside Dental Leeds',
        sites: [
          {
            origin: 'https://brightsidedental.example',
            stored: false,
            named: true,
          },
          // Held already, under another spelling of its host.
          {
            origin: 'https://www.northern-supplies.example',
            stored: true,
            named: false,
          },
        ],
      },
      {
        kind: 'quoted_name',
        query: '"ACME WIDGETS LIMITED"',
        sites: [
          { origin: 'https://other.example', stored: false, named: false },
          {
            origin: 'https://brightsidedental.example',
            stored: false,
            named: true,
          },
        ],
      },
    ]);
  });

  test('carries the sites a walk reads, new ones first, and what the walk came to', () => {
    const entry = sampleEntry(
      searched(['https://brightsidedental.example/'], ['https://b.example/']),
      NONE,
      PROVED,
    );
    expect(entry.mergedTop).toEqual([
      'https://brightsidedental.example',
      'https://b.example',
      'https://northern-supplies.example',
    ]);
    expect(entry.rewalk).toBe(true);
    expect(entry.outcome).toEqual(PROVED);
  });

  test('reads at most the five sites a walk does', () => {
    const many = Array.from({ length: 8 }, (_, i) => `https://n${i}.example/`);
    expect(
      sampleEntry(searched(many, []), NONE, PROVED).mergedTop,
    ).toHaveLength(5);
  });

  test('a row that gained no usable site was not walked, whatever is passed for it', () => {
    const crowded = new Set(['listings.example']);
    const entry = sampleEntry(
      searched(['https://listings.example/acme'], [], crowded),
      crowded,
      PROVED,
    );
    expect(entry.rewalk).toBe(false);
    expect(entry.outcome).toEqual({ kind: 'not_walked' });
    expect(entry.queries[0].sites).toEqual([]);
  });
});

describe('outcomeRecorder', () => {
  const walked: RewalkRow = asRewalkRow(row, {
    candidates: row.candidates,
    newSites: [],
    rejectedResults: 0,
  });
  const proof: DiscoveryOutcome = {
    url: 'https://brightsidedental.example',
    evidenceUrl: 'https://brightsidedental.example/privacy',
    evidence: 'crn_on_page',
    rank: 1,
  };

  test('keeps what the walk would have written, and reports it written', async () => {
    const recorder = outcomeRecorder();
    expect(await recorder.upgrade(walked, proof)).toBe(true);
    expect(recorder.outcomeOf('03260168')).toEqual(PROVED);
  });

  test('a row read with nothing proved, and one that could not be read, are told apart', async () => {
    const recorder = outcomeRecorder();
    await recorder.markWalked(walked);
    expect(recorder.outcomeOf('03260168')).toEqual({ kind: 'none' });
    await recorder.markUnreadable({ ...walked, companyNumber: '03260169' });
    expect(recorder.outcomeOf('03260169')).toEqual({ kind: 'unreadable' });
  });

  test('a row the walk left as it was has no verdict', async () => {
    const recorder = outcomeRecorder();
    await recorder.recordStated([]);
    expect(recorder.outcomeOf('03260168')).toEqual({ kind: 'not_judged' });
  });

  test('an outcome with no site is not a proof', async () => {
    const recorder = outcomeRecorder();
    const nothing: DiscoveryOutcome = {
      url: null,
      evidenceUrl: null,
      evidence: 'none',
      rank: null,
    };
    expect(await recorder.upgrade(walked, nothing)).toBe(false);
    expect(recorder.outcomeOf('03260168')).toEqual({ kind: 'not_judged' });
  });
});

describe('tallySample', () => {
  const entry = (over: Partial<SampleEntry> = {}): SampleEntry => ({
    ...sampleEntry(
      searched(
        ['https://brightsidedental.example/'],
        ['https://brightsidedental.example/about', 'https://other.example/'],
      ),
      NONE,
      PROVED,
    ),
    ...over,
  });

  test('credits a proved site to every query that returned it', () => {
    expect(tallySample([entry()])).toEqual({
      newSiteNamesCompany: 1,
      proved: 1,
      provedBy: { register_name: 1, register_town: 0, quoted_name: 1 },
      provedOnStoredSite: 0,
    });
  });

  test('a site proved on a re-read of a stored result is no query’s find', () => {
    const tally = tallySample([
      entry({
        outcome: {
          kind: 'proved',
          evidence: 'postcode_on_page',
          url: 'https://northern-supplies.example',
          evidenceUrl: null,
        },
      }),
    ]);
    expect(tally.proved).toBe(1);
    expect(tally.provedOnStoredSite).toBe(1);
    expect(tally.provedBy).toEqual({
      register_name: 0,
      register_town: 0,
      quoted_name: 0,
    });
  });

  test('counts a naming new site whether or not the walk proved it', () => {
    const tally = tallySample([
      entry({ outcome: { kind: 'none' } }),
      entry({ outcome: { kind: 'unreadable' } }),
    ]);
    expect(tally).toMatchObject({ newSiteNamesCompany: 2, proved: 0 });
  });

  test('a naming site past the five a walk reads is not counted', () => {
    const filler = Array.from(
      { length: 5 },
      (_, i) => `https://n${i}.example/`,
    );
    const late = sampleEntry(
      searched([...filler, 'https://brightsidedental.example/'], []),
      NONE,
      { kind: 'none' },
    );
    expect(tallySample([late]).newSiteNamesCompany).toBe(0);
  });
});
