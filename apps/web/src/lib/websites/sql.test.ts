import { describe, expect, test } from 'bun:test';

import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { makeFakeSql } from './fake-sql';
import { publishableWebsiteGate } from './publishable';
import { awaitsSecondRead, revalidate, TAKEN_OFF } from './revalidate';
import { sponsorNamesColumnFor, SPONSOR_NAMES_KEY } from './sponsor-names';
import { SPONSOR_TOWNS_KEY, sponsorTownsColumnFor } from './sponsor-towns';
import {
  makeApplyResult,
  makeCoverage,
  makeSelectRows,
  secondReadCap,
} from './sql';
import type { SweepRow } from './sweep';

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

describe('makeSelectRows: whether a pass has checked the row where it is', () => {
  test('reads the check, which a site chosen with no proof stands on', async () => {
    const { sql, calls } = makeFakeSql([
      {
        company_number: '09990117',
        url: 'https://a.example',
        ever_checked: true,
      },
      {
        company_number: '09990118',
        url: 'https://b.example',
        ever_checked: false,
      },
      { company_number: '09990119', url: 'https://c.example' },
      {
        company_number: '09990120',
        url: 'https://d.example',
        ever_checked: 't',
      },
    ]);
    const rows = await makeSelectRows(sql)(10);
    // The stamp a move clears, and never a row a failed read took off: that read stamped it too.
    expect(calls[0].text.replace(/\s+/g, ' ')).toContain(
      "(w.checked_at IS NOT NULL AND w.status NOT IN ('pending', 'unreachable', 'dead')) AS ever_checked,",
    );
    expect(rows.map((r) => r.everChecked)).toEqual([true, false, false, false]);
  });
});

describe('makeSelectRows: one status', () => {
  const flat = (text: string) => text.replace(/\s+/g, ' ');

  /** The predicate that names a row waiting on its second read, as a pattern. */
  const WAITS =
    "\\(w\\.failure_count > 0 AND w\\.status NOT IN \\('unreachable', 'dead'\\)\\)";

  test('unset, the pass takes rows that wait on their second read, then every row by age', async () => {
    const { sql, calls } = makeFakeSql();
    await makeSelectRows(sql)(10);
    expect(flat(calls[0].text)).toMatch(
      new RegExp(
        `WHERE w\\.url IS NOT NULL AND \\(\\$\\d+::text IS NULL OR w\\.status = \\$\\d+\\) AND \\( NOT ${WAITS} OR w\\.company_number IN \\(SELECT company_number FROM waiting\\) \\) ORDER BY ${WAITS} DESC, w\\.checked_at ASC NULLS FIRST LIMIT \\$\\d+`,
      ),
    );
    expect(calls[0].params).toEqual([null, null, 5, null, null, 10]);
  });

  test('at most half a slice waits on a second read, the oldest of them, so every pass reads rows that do not', async () => {
    // One origin serves hundreds of adjacent rows: unbounded, its rows failing twice could be every slice from then on.
    expect([1, 2, 3, 25, 600].map(secondReadCap)).toEqual([0, 1, 1, 12, 300]);
    // Whatever its size, a slice has room for a row that does not wait.
    for (let maxRows = 1; maxRows <= 601; maxRows++) {
      expect(secondReadCap(maxRows), String(maxRows)).toBeLessThan(maxRows);
    }
    const { sql, calls } = makeFakeSql();
    await makeSelectRows(sql)(600);
    expect(flat(calls[0].text)).toMatch(
      new RegExp(
        `^ WITH waiting AS \\( SELECT w\\.company_number FROM company_websites w WHERE w\\.url IS NOT NULL AND \\(\\$1::text IS NULL OR w\\.status = \\$2\\) AND ${WAITS} ORDER BY w\\.checked_at ASC NULLS FIRST LIMIT \\$3 \\) SELECT `,
      ),
    );
    expect(calls[0].params).toEqual([null, null, 300, null, null, 600]);
  });

  test('a slice of one takes no row that waits, so a pass of one row still moves on', async () => {
    // Its second read held for want of an answer, a row that waits would be every one-row slice from then on.
    const { sql, calls } = makeFakeSql();
    await makeSelectRows(sql)(1);
    expect(calls[0].params).toEqual([null, null, 0, null, null, 1]);
  });

  test('the rows it reads first are the ones the pass counts as second reads', async () => {
    // A never-checked backlog a slice long would otherwise hold a second read back, the row listed all the while.
    const { sql, calls } = makeFakeSql();
    await makeSelectRows(sql)(10);
    const named = /w\.failure_count > 0 AND w\.status NOT IN \(([^)]*)\)/.exec(
      flat(calls[0].text),
    );
    const off = (named?.[1] ?? '').split(', ').map((s) => s.replace(/'/g, ''));
    expect(off).toEqual([...TAKEN_OFF]);
    for (const status of [
      'pending',
      'verified',
      'candidate',
      'unreachable',
      'none',
      'dead',
    ] as const) {
      expect(awaitsSecondRead({ status, failureCount: 1 }), status).toBe(
        !off.includes(status),
      );
      expect(awaitsSecondRead({ status, failureCount: 0 }), status).toBe(false);
    }
  });

  test('set, only rows an earlier pass left in that status, still oldest-checked first', async () => {
    for (const status of ['unreachable', 'dead'] as const) {
      const { sql, calls } = makeFakeSql();
      await makeSelectRows(sql, { status })(25);
      expect(calls[0].params).toEqual([status, status, 12, status, status, 25]);
    }
  });
});

// Two passes can hold one row at once: an operator's run beside a scheduled one.
describe('makeApplyResult: the lock', () => {
  /** The statement with its comments dropped and its whitespace flattened. */
  const flat = (text: string) =>
    text.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim();

  const row = (over: Partial<SweepRow> = {}): SweepRow => ({
    companyNumber: '09990117',
    url: 'https://a.example',
    status: 'unreachable',
    evidence: 'postcode_on_page',
    failureCount: 1,
    postcode: null,
    everChecked: true,
    evidenceUrl: 'https://a.example/contact',
    confidence: '0.850',
    companyName: '',
    sponsorNames: [],
    registerTowns: [],
    locality: null,
    pinned: false,
    verifiedDaysAgo: 40,
    ...over,
  });

  /** A read that answers on another form of the address and finds the number: every value it writes differs from the one read. */
  const foundAfresh = (read: SweepRow) =>
    revalidate({
      storedUrl: read.url,
      evidence: read.evidence,
      status: read.status,
      failureCount: read.failureCount,
      attemptedUrl: 'https://www.a.example',
      outcome: { ok: true },
      crnFoundAt: 'https://www.a.example/terms',
    });

  /** A failed read of the row: one more, for the row as read. */
  const failedAgain = (read: SweepRow) =>
    revalidate({
      storedUrl: read.url,
      evidence: read.evidence,
      status: read.status,
      failureCount: read.failureCount,
      attemptedUrl: read.url,
      outcome: { ok: false, reason: 'timeout' },
    });

  test('writes only a row that still holds every value the decision read', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '09990117' }]);
    const read = row();
    const result = foundAfresh(read);
    expect(await makeApplyResult(sql)(read, result)).toBe(true);

    const [set, where] = flat(calls[0].text).split(' WHERE ');
    expect(where).toMatch(
      /^company_number = \$\d+ AND url = \$\d+ AND evidence = \$\d+ AND confidence IS NOT DISTINCT FROM \$\d+::numeric AND status = \$\d+ AND failure_count = \$\d+ AND evidence_url IS NOT DISTINCT FROM \$\d+::text AND \(url_pinned_at IS NOT NULL\) = \$\d+::boolean RETURNING company_number$/,
    );
    const written = (set.match(/\$\d+/g) ?? []).length;
    // What it writes is the decision's.
    expect(calls[0].params.slice(0, written)).toEqual([
      'https://www.a.example',
      'verified',
      'crn_on_page',
      'https://www.a.example/terms',
      result.confidence,
      0,
      true,
      true,
      false,
    ]);
    // What it locks on is the row as read.
    expect(calls[0].params.slice(written)).toEqual([
      '09990117',
      'https://a.example',
      'postcode_on_page',
      '0.850',
      'unreachable',
      1,
      'https://a.example/contact',
      false,
    ]);
  });

  test('a pinned row with no proof page and no confidence is compared as such', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '09990117' }]);
    const read = row({ evidenceUrl: null, confidence: null, pinned: true });
    await makeApplyResult(sql)(read, failedAgain(read));
    expect(calls[0].params.slice(-5)).toEqual([
      null,
      'unreachable',
      1,
      null,
      true,
    ]);
  });

  test('the proof date is stamped, cleared or left as the decision says', async () => {
    const dateOf = async (result: ReturnType<typeof revalidate>) => {
      const { sql, calls } = makeFakeSql([{ company_number: '09990117' }]);
      await makeApplyResult(sql)(row(), result);
      const [set] = flat(calls[0].text).split(' WHERE ');
      expect(set).toMatch(
        /verified_at = CASE WHEN \$\d+ THEN now\(\) WHEN \$\d+ THEN NULL ELSE verified_at END$/,
      );
      const written = (set.match(/\$\d+/g) ?? []).length;
      return calls[0].params.slice(written - 2, written);
    };
    // A read that verifies stamps it.
    expect(await dateOf(foundAfresh(row()))).toEqual([true, false]);
    // A read that leaves the row held clears it: a parked page where the site was.
    const held = revalidate({
      storedUrl: 'https://a.example',
      evidence: 'postcode_on_page',
      status: 'verified',
      failureCount: 0,
      attemptedUrl: 'https://a.example',
      outcome: { ok: true },
      looksParked: true,
    });
    expect(held.status).toBe('candidate');
    expect(await dateOf(held)).toEqual([false, true]);
    // A pass that read nothing leaves it.
    expect(await dateOf(failedAgain(row()))).toEqual([false, false]);
  });

  test('the check is stamped, but for a row one failed read left for the next pass', async () => {
    const stampOf = async (read: SweepRow) => {
      const { sql, calls } = makeFakeSql([{ company_number: '09990117' }]);
      await makeApplyResult(sql)(read, failedAgain(read));
      const [set] = flat(calls[0].text).split(' WHERE ');
      expect(set).toMatch(
        /failure_count = \$\d+, checked_at = CASE WHEN \$\d+ THEN now\(\) ELSE checked_at END, verified_at = /,
      );
      const written = (set.match(/\$\d+/g) ?? []).length;
      // The failure count, then whether the check is stamped.
      return calls[0].params.slice(written - 4, written - 2);
    };
    // A listed row's first failed read: counted, and its place in the queue kept.
    expect(await stampOf(row({ status: 'verified', failureCount: 0 }))).toEqual(
      [1, false],
    );
    // Its second takes it off, stamped.
    expect(await stampOf(row({ status: 'verified', failureCount: 1 }))).toEqual(
      [2, true],
    );
    // A row already off is stamped at every failure.
    expect(await stampOf(row())).toEqual([2, true]);
  });

  test('a row moved since is not written, and the pass is told', async () => {
    const { sql } = makeFakeSql([]);
    const read = row();
    expect(await makeApplyResult(sql)(read, failedAgain(read))).toBe(false);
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
