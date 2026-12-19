import { describe, expect, test } from 'bun:test';

import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { makeFakeSql } from './fake-sql';
import { publishableWebsiteGate } from './publishable';
import { sponsorNamesColumnFor, SPONSOR_NAMES_KEY } from './sponsor-names';
import { SPONSOR_TOWNS_KEY, sponsorTownsColumnFor } from './sponsor-towns';
import { makeCoverage, makeSelectRows } from './sql';

const dialect = new PgDialect();

describe('makeSelectRows', () => {
  test("reads the company's names and places, which a name_and_place re-check reads", async () => {
    const { sql, calls } = makeFakeSql([
      {
        company_number: '09990117',
        url: 'https://www.qmx.co.uk',
        company_name: 'QUILLMERE ANALYTICS LIMITED',
        locality: 'Harrogate',
        [SPONSOR_NAMES_KEY]: ['Quillmere Analytics Ltd'],
        [SPONSOR_TOWNS_KEY]: ['Harrogate'],
      },
      { company_number: '09990118', url: 'https://hestwick.co.uk' },
    ]);
    const rows = await makeSelectRows(sql)(10);
    expect(calls[0].text.replace(/\s+/g, ' ')).toContain(
      "p.postal_code, coalesce(p.company_name, '') AS company_name, p.locality,",
    );
    // Keyed on the website row, so a company without a profile keeps its register entries.
    expect(calls[0].text).toContain(sponsorNamesColumnFor('w.company_number'));
    expect(calls[0].text).toContain(sponsorTownsColumnFor('w.company_number'));
    expect(
      rows.map((r) => [
        r.companyName,
        r.sponsorNames,
        r.registerTowns,
        r.locality,
      ]),
    ).toEqual([
      [
        'QUILLMERE ANALYTICS LIMITED',
        ['Quillmere Analytics Ltd'],
        ['Harrogate'],
        'Harrogate',
      ],
      ['', [], [], null],
    ]);
  });
});

describe('makeSelectRows: an address the owner pinned', () => {
  test('reads the pin, which the proof-page rule asks for', async () => {
    const { sql, calls } = makeFakeSql([
      { company_number: '00084909', url: 'https://a.example', pinned: true },
      { company_number: '09990118', url: 'https://b.example', pinned: false },
      { company_number: '09990119', url: 'https://c.example' },
    ]);
    const rows = await makeSelectRows(sql)(10);
    expect(calls[0].text.replace(/\s+/g, ' ')).toContain(
      '(w.url_pinned_at IS NOT NULL) AS pinned,',
    );
    expect(rows.map((r) => r.pinned)).toEqual([true, false, false]);
  });
});

describe('makeSelectRows: how long ago a pass verified the row', () => {
  test('reads the days since, which the earlier-proof rule asks for', async () => {
    const { sql, calls } = makeFakeSql([
      {
        company_number: '09990117',
        url: 'https://a.example',
        verified_days: 61.5,
      },
      {
        company_number: '09990118',
        url: 'https://b.example',
        verified_days: '12.25',
      },
      {
        company_number: '09990119',
        url: 'https://c.example',
        verified_days: null,
      },
      { company_number: '09990120', url: 'https://d.example' },
      {
        company_number: '09990121',
        url: 'https://e.example',
        verified_days: 'soon',
      },
    ]);
    const rows = await makeSelectRows(sql)(10);
    expect(calls[0].text.replace(/\s+/g, ' ')).toContain(
      '(EXTRACT(EPOCH FROM (now() - w.verified_at)) / 86400)::float8 AS verified_days,',
    );
    // No date, or anything that is not a number, is no dated proof.
    expect(rows.map((r) => r.verifiedDaysAgo)).toEqual([
      61.5,
      12.25,
      null,
      null,
      null,
    ]);
  });
});

describe('makeSelectRows: one status', () => {
  const flat = (text: string) => text.replace(/\s+/g, ' ');

  test('unset, the pass takes every row by age', async () => {
    const { sql, calls } = makeFakeSql();
    await makeSelectRows(sql)(10);
    expect(flat(calls[0].text)).toMatch(
      /WHERE w\.url IS NOT NULL AND \(\$(\d+)::text IS NULL OR w\.status = \$\d+\) ORDER BY w\.checked_at ASC NULLS FIRST/,
    );
    expect(calls[0].params).toEqual([null, null, 10]);
  });

  test('set, only rows an earlier pass left in that status, still oldest-checked first', async () => {
    for (const status of ['unreachable', 'dead'] as const) {
      const { sql, calls } = makeFakeSql();
      await makeSelectRows(sql, { status })(25);
      expect(calls[0].params).toEqual([status, status, 25]);
    }
  });
});

describe('makeCoverage', () => {
  test('counts renderable rows through the page gate itself', async () => {
    // It used to bind PUBLISHABLE_EVIDENCE in hand-written SQL, which would
    // have left the shared-postcode arm out of the figure every run reports.
    let rendered = { sql: '', params: [] as unknown[] };
    const db = {
      execute: async (query: SQL) => {
        rendered = dialect.sqlToQuery(query);
        return {
          rows: [
            {
              sponsors: 9,
              identified: 7,
              renderable: 5,
              dead_total: 2,
              never_checked: 1,
            },
          ],
        };
      },
    } as unknown as Parameters<typeof makeCoverage>[0];

    expect(await makeCoverage(db)()).toEqual({
      sponsors: 9,
      identified: 7,
      renderable: 5,
      deadTotal: 2,
      neverChecked: 1,
    });
    const gate = dialect.sqlToQuery(publishableWebsiteGate());
    expect(rendered.sql.replace(/\s+/g, ' ')).toContain(
      `FROM company_websites JOIN mapped ON mapped.cn = company_websites.company_number WHERE ${gate.sql})::int AS renderable`,
    );
    expect(rendered.params).toEqual(gate.params);
  });
});
