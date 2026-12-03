import { describe, expect, test } from 'bun:test';

import type { ReviewedEntry, ReviewedPage, ReviewedRow } from './reviewed';
import {
  applyReviewed,
  type ListedReviewed,
  type PlanDeps,
  planReviewed,
  type ReviewedPlan,
  sharedInList,
} from './reviewed-run';

const site = 'https://www.harrowbyjoinery.co.uk';
const other = 'https://www.quillmere.co.uk';

const entry = (over: Partial<ReviewedEntry> = {}): ReviewedEntry => ({
  companyNumber: '01234567',
  url: site,
  linkUrl: null,
  fact: 'a director is named on the team page',
  ...over,
});

const listed = (
  companyNumber: string,
  over: Partial<ReviewedRow> = {},
): ListedReviewed => {
  const row: ReviewedRow = {
    source: 'search',
    status: 'none',
    evidence: 'none',
    url: null,
    candidates: [`${site}/about`, `${other}/`],
    companyStatus: 'active',
    companyName: 'Harrowby Joinery Ltd',
    sponsorNames: ['Quillmere Ltd'],
    ...over,
  };
  return {
    companyNumber,
    stored: { company_number: companyNumber, url: row.url, source: row.source },
    rowHash: `hash-${companyNumber}`,
    row,
  };
};

const real = (url: string): ReviewedPage => ({
  ok: true,
  url,
  html: `<html><body><p>${'x'.repeat(600)}</p></body></html>`,
});

/** Plan dependencies over the given rows, recording every fetch and pause. */
function harness(
  rows: ListedReviewed[],
  over: Partial<PlanDeps> = {},
): { deps: PlanDeps; fetched: string[]; pauses: number[]; asked: string[][] } {
  const fetched: string[] = [];
  const pauses: number[] = [];
  const asked: string[][] = [];
  const deps: PlanDeps = {
    read: async (companyNumbers) => {
      asked.push([...companyNumbers]);
      return rows;
    },
    crowdedHosts: new Set(),
    fetchSite: async (url) => {
      fetched.push(`site ${url}`);
      return real(`${url}/`);
    },
    fetchPage: async (url) => {
      fetched.push(`page ${url}`);
      return real(url);
    },
    sleep: async (ms) => {
      pauses.push(ms);
    },
    delayMs: 250,
    ...over,
  };
  return { deps, fetched, pauses, asked };
}

describe('planReviewed', () => {
  test('plans a write for a site its row admits and whose homepage reads as a site', async () => {
    const row = listed('01234567');
    const h = harness([row]);
    const plan = await planReviewed([entry()], h.deps);
    expect(h.asked).toEqual([['01234567']]);
    expect(plan.rows).toEqual([row]);
    expect([...plan.writes]).toEqual([
      ['01234567', { url: site, linkUrl: null }],
    ]);
    expect(plan.results).toEqual([
      { companyNumber: '01234567', outcome: 'ready', linkDropped: false },
    ]);
    expect(plan.planned).toMatchObject({ ready: 1, missing: 0, taken: 0 });
    expect(h.fetched).toEqual([`site ${site}`]);
    expect(h.pauses).toEqual([250]);
  });

  test('a row that refuses the site is counted and never fetched', async () => {
    const h = harness([
      listed('01234567', { source: 'cqc' }),
      listed('02222222', {
        status: 'verified',
        evidence: 'assessed',
        url: site,
      }),
      listed('03333333', { companyStatus: 'dissolved' }),
      listed('04444444', { candidates: [`${other}/`] }),
      listed('05555555', { companyName: 'Unrelated Trading Ltd' }),
    ]);
    const plan = await planReviewed(
      [
        entry(),
        entry({ companyNumber: '02222222' }),
        entry({ companyNumber: '03333333' }),
        entry({ companyNumber: '04444444' }),
        entry({ companyNumber: '05555555' }),
        entry({ companyNumber: '09999999' }),
      ],
      h.deps,
    );
    expect(plan.results.map((r) => r.outcome)).toEqual([
      'not_search',
      'taken',
      'inactive',
      'not_stored',
      'not_named',
      'missing',
    ]);
    expect(plan.planned).toEqual({
      ready: 0,
      link_dropped: 0,
      missing: 1,
      not_search: 1,
      taken: 1,
      inactive: 1,
      not_stored: 1,
      not_named: 1,
      unread: 0,
      directory: 0,
      served_elsewhere: 0,
      holding_page: 0,
      thin: 0,
    });
    expect(plan.rows).toEqual([]);
    expect(plan.writes.size).toBe(0);
    expect(h.fetched).toEqual([]);
    expect(h.pauses).toEqual([]);
  });

  test('a homepage that does not read as a site holds the row', async () => {
    const pages: Record<string, ReviewedPage> = {
      '01234567': { ok: false },
      '05555555': real('https://www.yell.com/biz/harrowby-joinery'),
      '02222222': real('https://www.elsewhere-trading.co.uk/'),
      '03333333': {
        ok: true,
        url: `${site}/`,
        html: '<html><body><p>We have ceased trading.</p></body></html>',
      },
      '04444444': {
        ok: true,
        url: `${site}/`,
        html: '<html><body><p>Welcome</p></body></html>',
      },
    };
    const numbers = Object.keys(pages);
    let next = 0;
    const h = harness(
      numbers.map((n) => listed(n)),
      { fetchSite: async () => pages[numbers[next++]] },
    );
    const plan = await planReviewed(
      numbers.map((companyNumber) => entry({ companyNumber })),
      h.deps,
    );
    expect(plan.results.map((r) => r.outcome)).toEqual([
      'unread',
      'directory',
      'served_elsewhere',
      'holding_page',
      'thin',
    ]);
    expect(plan.planned).toMatchObject({
      ready: 0,
      unread: 1,
      directory: 1,
      served_elsewhere: 1,
      holding_page: 1,
      thin: 1,
    });
    expect(plan.writes.size).toBe(0);
    expect(plan.rows).toEqual([]);
  });

  test('a fetch that throws is a page that could not be read, and the run goes on', async () => {
    let calls = 0;
    const h = harness([listed('01234567'), listed('02222222')], {
      fetchSite: async (url) => {
        calls += 1;
        if (calls === 1) throw new Error(`getaddrinfo ENOTFOUND ${url}`);
        return real(`${url}/`);
      },
    });
    const plan = await planReviewed(
      [entry(), entry({ companyNumber: '02222222' })],
      h.deps,
    );
    expect(plan.results.map((r) => r.outcome)).toEqual(['unread', 'ready']);
  });

  test('a link page that loads on the site is kept', async () => {
    const link = `${site}/en-gb`;
    const h = harness([listed('01234567')]);
    const plan = await planReviewed([entry({ linkUrl: link })], h.deps);
    expect(plan.writes.get('01234567')).toEqual({ url: site, linkUrl: link });
    expect(plan.planned).toMatchObject({ ready: 1, link_dropped: 0 });
    expect(h.fetched).toEqual([`site ${site}`, `page ${link}`]);
    expect(h.pauses).toEqual([250, 250]);
  });

  test('a link page that does not hold is dropped, and the site still written', async () => {
    const link = `${site}/en-gb`;
    for (const page of [
      { ok: false } as const,
      real('https://www.elsewhere-trading.co.uk/en-gb'),
      { ok: true, url: link, html: '<html><body><p>Menu</p></body></html>' },
    ]) {
      const h = harness([listed('01234567')], { fetchPage: async () => page });
      const plan = await planReviewed([entry({ linkUrl: link })], h.deps);
      expect(plan.writes.get('01234567')).toEqual({ url: site, linkUrl: null });
      expect(plan.results).toEqual([
        { companyNumber: '01234567', outcome: 'ready', linkDropped: true },
      ]);
      expect(plan.planned).toMatchObject({ ready: 1, link_dropped: 1 });
    }
  });

  test('a held site’s link page is never fetched', async () => {
    const h = harness([listed('01234567')], {
      fetchSite: async () => ({ ok: false }),
    });
    await planReviewed([entry({ linkUrl: `${site}/en-gb` })], h.deps);
    expect(h.fetched).toEqual([]);
  });

  test('every listed site has one outcome, and the counts add up to the list', async () => {
    const h = harness([listed('01234567'), listed('02222222', { url: other })]);
    const entries = [
      entry(),
      entry({ companyNumber: '02222222' }),
      entry({ companyNumber: '03333333' }),
    ];
    const plan = await planReviewed(entries, h.deps);
    const { link_dropped: _, ...outcomes } = plan.planned;
    expect(Object.values(outcomes).reduce((a, b) => a + b, 0)).toBe(
      entries.length,
    );
    expect(plan.results.map((r) => r.companyNumber)).toEqual(
      entries.map((e) => e.companyNumber),
    );
  });
});

describe('applyReviewed', () => {
  const plan = (rows: ListedReviewed[]): ReviewedPlan => ({
    rows,
    writes: new Map(
      rows.map((r) => [r.companyNumber, { url: site, linkUrl: null }]),
    ),
    results: [],
    planned: {},
  });

  test('backs up every row it changes, as stored, before the first write', async () => {
    const rows = [listed('01234567'), listed('02222222')];
    const order: string[] = [];
    const backups: Record<string, unknown>[][] = [];
    const result = await applyReviewed(plan(rows), {
      backup: async (stored) => {
        order.push('backup');
        backups.push(stored);
      },
      write: async (row, write) => {
        order.push(`write ${row.companyNumber} ${row.rowHash} ${write.url}`);
        return 'written';
      },
    });
    expect(order).toEqual([
      'backup',
      `write 01234567 hash-01234567 ${site}`,
      `write 02222222 hash-02222222 ${site}`,
    ]);
    expect(backups).toEqual([rows.map((r) => r.stored)]);
    expect(backups[0][0]).toBe(rows[0].stored);
    expect(result).toEqual({
      applied: { written: 2, changed: 0, failed: 0, not_attempted: 0 },
      backedUp: 2,
      failure: null,
    });
  });

  test('a failed backup writes nothing', async () => {
    let writes = 0;
    const result = await applyReviewed(plan([listed('01234567')]), {
      backup: async () => {
        throw new Error('EEXIST');
      },
      write: async () => {
        writes += 1;
        return 'written';
      },
    });
    expect(writes).toBe(0);
    expect(result).toEqual({
      applied: { written: 0, changed: 0, failed: 0, not_attempted: 1 },
      backedUp: 0,
      failure: 'nothing was written, as the backup failed: EEXIST',
    });
  });

  test('a row changed since it was read is left, and fails the run', async () => {
    const result = await applyReviewed(
      plan([listed('01234567'), listed('02222222')]),
      {
        backup: async () => {},
        write: async (row) =>
          row.companyNumber === '01234567' ? 'changed' : 'written',
      },
    );
    expect(result.applied).toMatchObject({ written: 1, changed: 1, failed: 0 });
    expect(result.backedUp).toBe(2);
    expect(result.failure).toContain('rows changed since they were read');
  });

  test('a write that throws stops the run, with the counts so far and nothing of the row in its message', async () => {
    const rows = [
      listed('01234567'),
      listed('02222222'),
      listed('03333333'),
      listed('04444444'),
    ];
    const attempted: string[] = [];
    const result = await applyReviewed(plan(rows), {
      backup: async () => {},
      write: async (row, write) => {
        attempted.push(row.companyNumber);
        if (row.companyNumber === '02222222') {
          throw new Error(
            `connection lost writing ${row.companyNumber} at ${write.url}/`,
          );
        }
        return 'written';
      },
    });
    // The rows after the failed one are not tried: the fault is not theirs to find.
    expect(attempted).toEqual(['01234567', '02222222']);
    expect(result.applied).toEqual({
      written: 1,
      changed: 0,
      failed: 1,
      not_attempted: 2,
    });
    expect(result.backedUp).toBe(4);
    expect(result.failure).toBe(
      'a write failed and the run stopped: Error: connection lost writing <company> at https://www.<host>/',
    );
  });

  test('a backed-up row with no write planned stops the run rather than passing as done', async () => {
    const rows = [listed('01234567')];
    const result = await applyReviewed(
      { ...plan(rows), writes: new Map() },
      { backup: async () => {}, write: async () => 'written' },
    );
    expect(result.applied).toMatchObject({ written: 0, failed: 1 });
    expect(result.failure).toContain('a write failed and the run stopped');
  });

  test('with nothing to write, nothing is backed up or written', async () => {
    let touched = 0;
    const result = await applyReviewed(plan([]), {
      backup: async () => {
        touched += 1;
      },
      write: async () => {
        touched += 1;
        return 'written';
      },
    });
    expect(touched).toBe(0);
    expect(result).toEqual({
      applied: { written: 0, changed: 0, failed: 0, not_attempted: 0 },
      backedUp: 0,
      failure: null,
    });
  });

  test('writes what was planned for each row, its link included', async () => {
    const rows = [listed('01234567')];
    const written: unknown[] = [];
    await applyReviewed(
      {
        ...plan(rows),
        writes: new Map([
          ['01234567', { url: site, linkUrl: `${site}/en-gb` }],
        ]),
      },
      {
        backup: async () => {},
        write: async (row, write) => {
          written.push({ row, write });
          return 'written';
        },
      },
    );
    expect(written).toEqual([
      {
        row: { companyNumber: '01234567', rowHash: 'hash-01234567' },
        write: { url: site, linkUrl: `${site}/en-gb` },
      },
    ]);
  });
});

describe('sharedInList', () => {
  test('a site is its host, whatever the www', () => {
    expect(
      sharedInList([
        entry(),
        entry({
          companyNumber: '02222222',
          url: 'https://harrowbyjoinery.co.uk',
        }),
      ]),
    ).toBe(1);
    // Another host of the domain is another site.
    expect(
      sharedInList([
        entry(),
        entry({
          companyNumber: '02222222',
          url: 'https://shop.harrowbyjoinery.co.uk',
        }),
      ]),
    ).toBe(0);
  });

  test('counts the sites listed for more than one company', () => {
    expect(sharedInList([])).toBe(0);
    expect(
      sharedInList([entry(), entry({ companyNumber: '02222222', url: other })]),
    ).toBe(0);
    expect(
      sharedInList([
        entry(),
        entry({ companyNumber: '02222222' }),
        entry({ companyNumber: '03333333' }),
        entry({ companyNumber: '04444444', url: other }),
        entry({ companyNumber: '05555555', url: other }),
        entry({
          companyNumber: '06666666',
          url: 'https://www.acmewidgets.co.uk',
        }),
      ]),
    ).toBe(2);
  });
});
