import { describe, expect, test } from 'bun:test';

import { makeFakeSql } from './fake-sql';
import { CURRENT_WALK_VERSION } from './rewalk';
import type { Merged, SecondSearchRow } from './second-search';
import {
  makeBankSecondSearch,
  makeReadSettledEmpty,
} from './second-search-sql';
import { SPONSOR_NAMES_COLUMN, SPONSOR_NAMES_KEY } from './sponsor-names';
import { SPONSOR_TOWNS_COLUMN, SPONSOR_TOWNS_KEY } from './sponsor-towns';

const flat = (text: string) => text.replace(/\s+/g, ' ');

/** The condition between a query's main WHERE and whatever follows it. */
const settledOf = (text: string, end: string) => {
  const from = text.indexOf(' WHERE w.source');
  return text.slice(from + ' WHERE '.length, text.indexOf(end, from)).trim();
};

describe('makeReadSettledEmpty', () => {
  test('reads only empty search rows the current walk has read, for active companies on the register', async () => {
    for (const selection of [{}, { seed: 's' }]) {
      const { sql, calls } = makeFakeSql();
      await makeReadSettledEmpty(sql, selection)(0, 10);
      const text = flat(calls[0].text);
      expect(text).toContain(
        "w.source = 'search' AND w.status = 'none' AND w.evidence = 'none' AND w.url IS NULL",
      );
      // A row the walk has yet to read may still be settled at no credit.
      expect(text).toContain(`w.walk_version = ${CURRENT_WALK_VERSION}`);
      expect(text).toContain("p.company_status = 'active'");
      expect(text).toContain("coalesce(p.company_name, '') <> ''");
      expect(text).toContain(
        'EXISTS ( SELECT 1 FROM hmrc_company_mapping s JOIN hmrc_skilled_workers h ON h.organisation_name = s.organisation_name WHERE s.company_number = w.company_number )',
      );
    }
  });

  test('skips a row already searched again, so no company is paid for twice', async () => {
    const { sql, calls } = makeFakeSql();
    await makeReadSettledEmpty(sql)(0, 10);
    expect(flat(calls[0].text)).toContain('AND w.second_searched_at IS NULL');
  });

  test("binds the worker's slice, by the bucket discovery uses", async () => {
    const { sql, calls } = makeFakeSql();
    await makeReadSettledEmpty(sql, { shard: { index: 3, count: 8 } })(
      500,
      250,
    );
    const text = flat(calls[0].text);
    expect(text).toMatch(
      /mod\( \('x' \|\| left\(md5\(w\.company_number\), 7\)\)::bit\(28\)::int, \$1::int \) = \$2::int/,
    );
    // The slice, then the page.
    expect(calls[0].params).toEqual([8, 3, 250, 500]);
    const whole = makeFakeSql();
    await makeReadSettledEmpty(whole.sql)(0, 10);
    expect(whole.calls[0].params).toEqual([1, 0, 10, 0]);
  });

  test('pages in company-number order, filtering before the page is cut', async () => {
    const { sql, calls } = makeFakeSql();
    await makeReadSettledEmpty(sql)(1000, 500);
    const text = flat(calls[0].text);
    expect(text).toMatch(/ORDER BY w\.company_number LIMIT \$3 OFFSET \$4 $/);
    expect(text.indexOf('second_searched_at IS NULL')).toBeLessThan(
      text.indexOf('ORDER BY'),
    );
  });

  test('a seeded read names neither new column nor a slice, so it runs before the migrations', async () => {
    const { sql, calls } = makeFakeSql();
    await makeReadSettledEmpty(sql, {
      seed: 'second-search-sample',
      shard: { index: 3, count: 8 },
    })(500, 250);
    const text = flat(calls[0].text);
    expect(text).not.toContain('second_searched_at');
    expect(text).not.toMatch(/\bw\.rejected_sites\b/);
    expect(text).not.toContain('mod(');
    expect(text).toMatch(
      /ORDER BY md5\(w\.company_number \|\| \$1::text\), w\.company_number LIMIT \$2 OFFSET \$3 $/,
    );
    expect(calls[0].params).toEqual(['second-search-sample', 250, 500]);
  });

  test('the seeded read and the resumable one take the same settled rows', async () => {
    const seeded = makeFakeSql();
    await makeReadSettledEmpty(seeded.sql, { seed: 's' })(0, 10);
    const resumable = makeFakeSql();
    await makeReadSettledEmpty(resumable.sql)(0, 10);
    const settled = settledOf(flat(seeded.calls[0].text), ' ORDER BY md5(');
    expect(settled).toStartWith("w.source = 'search'");
    expect(
      settledOf(flat(resumable.calls[0].text), ' AND w.second_searched_at'),
    ).toBe(settled);
  });

  test('reads what the queries and the merge need of a row', async () => {
    expect(SPONSOR_NAMES_COLUMN.endsWith(` AS ${SPONSOR_NAMES_KEY}`)).toBe(
      true,
    );
    expect(SPONSOR_TOWNS_COLUMN.endsWith(` AS ${SPONSOR_TOWNS_KEY}`)).toBe(
      true,
    );
    for (const selection of [{}, { seed: 's' }]) {
      const { sql, calls } = makeFakeSql([
        {
          company_number: '03260168',
          company_name: 'ACME WIDGETS LIMITED',
          town: 'Leeds',
          locality: 'Leeds',
          postal_code: 'LS1 4AP',
          candidates: ['https://a.example/', 7, null, 'https://b.example/'],
          rejected_sites: ['club-trust.example', 7],
          [SPONSOR_NAMES_KEY]: ['Acme Widgets Ltd T/A Acme Dental'],
          [SPONSOR_TOWNS_KEY]: ['Bradford'],
        },
        { company_number: '03260169', candidates: null },
      ]);
      const rows = await makeReadSettledEmpty(sql, selection)(0, 10);
      const text = flat(calls[0].text);
      expect(calls[0].text).toContain(SPONSOR_NAMES_COLUMN);
      expect(calls[0].text).toContain(SPONSOR_TOWNS_COLUMN);
      // The town the first query was asked at.
      expect(text).toContain(
        "coalesce(nullif(p.locality, ''), p.address_line_2, '') AS town",
      );
      expect(rows).toEqual([
        {
          companyNumber: '03260168',
          companyName: 'ACME WIDGETS LIMITED',
          sponsorNames: ['Acme Widgets Ltd T/A Acme Dental'],
          town: 'Leeds',
          postcode: 'LS1 4AP',
          registerTowns: ['Bradford'],
          locality: 'Leeds',
          candidates: ['https://a.example/', 'https://b.example/'],
          rejectedSites: ['club-trust.example'],
        },
        {
          companyNumber: '03260169',
          companyName: '',
          sponsorNames: [],
          town: '',
          postcode: null,
          registerTowns: [],
          locality: null,
          candidates: [],
          rejectedSites: [],
        },
      ]);
    }
  });

  test('reads the sites rejected for the company, which the merge leaves out', async () => {
    const { sql, calls } = makeFakeSql();
    await makeReadSettledEmpty(sql)(0, 10);
    expect(flat(calls[0].text)).toContain(
      'SELECT w.company_number, w.candidates, w.rejected_sites,',
    );
  });

  test('a seeded read takes the rejected sites off the row as JSON, so a sample leaves them out wherever the column exists', async () => {
    // Named as a column, the read would fail before the migration; left unread,
    // a sample would count a rejected site as a new one and walk it.
    const { sql, calls } = makeFakeSql([
      { company_number: '03260168', rejected_sites: ['club-trust.example'] },
      { company_number: '03260169', rejected_sites: null },
    ]);
    const rows = await makeReadSettledEmpty(sql, { seed: 's' })(0, 10);
    expect(flat(calls[0].text)).toContain(
      "to_jsonb(w)->'rejected_sites' AS rejected_sites,",
    );
    expect(rows.map((row) => row.rejectedSites)).toEqual([
      ['club-trust.example'],
      [],
    ]);
  });
});

describe('makeBankSecondSearch', () => {
  const row: SecondSearchRow = {
    companyNumber: '03260168',
    companyName: 'ACME WIDGETS LIMITED',
    sponsorNames: [],
    town: 'Leeds',
    postcode: null,
    registerTowns: [],
    locality: null,
    candidates: ['https://old.example/'],
    rejectedSites: ['club-trust.example'],
  };
  const withNewSite: Merged = {
    candidates: ['https://a.example/', 'https://old.example/'],
    newSites: ['https://a.example'],
    rejectedResults: 0,
  };
  const nothingNew: Merged = {
    candidates: ['https://www.endole.co.uk/x', 'https://old.example/'],
    newSites: [],
    rejectedResults: 0,
  };

  /** The SET and WHERE halves of the UPDATE. */
  const halves = (text: string) => ({
    set: text.slice(text.indexOf(' SET '), text.indexOf(' WHERE ')),
    where: text.slice(text.indexOf(' WHERE ')),
  });

  test('stores the merged results and the stamp only while the row is still an empty, unsearched search row', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '03260168' }]);
    expect(await makeBankSecondSearch(sql)(row, withNewSite)).toBe(true);
    const { set, where } = halves(flat(calls[0].text));
    expect(set).toContain('candidates = $1::jsonb');
    expect(set).toContain('second_searched_at = now()');
    expect(where).toContain(
      "AND source = 'search' AND status = 'none' AND evidence = 'none' AND url IS NULL AND second_searched_at IS NULL",
    );
    expect(calls[0].params[0]).toBe(JSON.stringify(withNewSite.candidates));
    expect(calls[0].params).toContain('03260168');
  });

  test('leaves a row given another rejected site since it was read: its merge may hold that site', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '03260168' }]);
    await makeBankSecondSearch(sql)(row, withNewSite);
    const { where } = halves(flat(calls[0].text));
    // A row that keeps none stores NULL, read as the empty list.
    expect(where).toContain(
      "AND coalesce(rejected_sites, '[]'::jsonb) = $5::jsonb",
    );
    expect(calls[0].params[4]).toBe(JSON.stringify(['club-trust.example']));
    const none = makeFakeSql([{ company_number: '03260168' }]);
    await makeBankSecondSearch(none.sql)(
      { ...row, rejectedSites: [] },
      withNewSite,
    );
    expect(none.calls[0].params[4]).toBe('[]');
  });

  test('clears the walk marker only where a usable site arrived, so the re-walk reads nothing twice for nothing', async () => {
    for (const [merged, rewalk] of [
      [withNewSite, true],
      [nothingNew, false],
    ] as const) {
      const { sql, calls } = makeFakeSql([{ company_number: '03260168' }]);
      await makeBankSecondSearch(sql)(row, merged);
      const { set } = halves(flat(calls[0].text));
      expect(set).toContain(
        'walk_version = CASE WHEN $2::boolean THEN NULL ELSE walk_version END',
      );
      expect(set).toContain(
        'walk_attempts = CASE WHEN $3::boolean THEN 0 ELSE walk_attempts END',
      );
      expect(calls[0].params.slice(1, 3)).toEqual([rewalk, rewalk]);
    }
  });

  test('never writes an answer: no site, status, evidence or check', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '03260168' }]);
    await makeBankSecondSearch(sql)(row, withNewSite);
    const { set } = halves(flat(calls[0].text));
    expect(set).not.toMatch(
      /\b(url|status|evidence|evidence_url|confidence|checked_at|verified_at)\s*=/,
    );
  });

  test('a row another job changed meanwhile reports false', async () => {
    const { sql } = makeFakeSql([]);
    expect(await makeBankSecondSearch(sql)(row, withNewSite)).toBe(false);
  });
});
