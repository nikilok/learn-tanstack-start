import { describe, expect, test } from 'bun:test';

import { makeFakeSql } from './fake-sql';
import { makeReadListed, makeRejectSite } from './rejected-site-sql';

const flat = (text: string) => text.replace(/\s+/g, ' ');
const trust = 'https://www.club-trust.org';
const candidates = [
  'https://www.club-trust.org/about',
  'https://www.club.co.uk/',
];
// The row as it was backed up, with its hash then.
const held = {
  companyNumber: '03260168',
  url: trust,
  candidates,
  rejectedSites: null as unknown,
  reviewedUrl: null as string | null,
  rowHash: 'e3b0c44298fc1c149afbf4c8996fb924',
};
// The same row backed up without the site on it, and keeping it as rejected.
const clean = {
  ...held,
  url: null,
  candidates: ['https://www.club.co.uk/'],
  rejectedSites: ['club-trust.org'],
};
const written = [{ company_number: '03260168' }];
/** The guard every write ends on, its two values the last bound. */
const guard = (first: number) =>
  `WHERE company_number = $${first} AND md5(company_websites::text) = $${first + 1}`;
const rejected = JSON.stringify(['club-trust.org']);

describe('makeReadListed', () => {
  test('reads each listed row exactly as stored, with its source and the hash its rejection is guarded on', async () => {
    // As to_jsonb renders a row: a timestamp to the microsecond, in no time zone.
    const stored = {
      company_number: '03260168',
      url: trust,
      candidates,
      rejected_sites: null,
      source: 'search',
      checked_at: '2026-10-20T03:00:00.123456',
    };
    const registry = {
      company_number: '04567890',
      url: null,
      reviewed_url: 'https://www.club.co.uk',
      candidates: null,
      source: 'cqc',
    };
    const { sql, calls } = makeFakeSql([
      { stored, row_hash: held.rowHash },
      { stored: registry, row_hash: 'c4ca4238a0b923820dcc509a6f75849b' },
    ]);
    const rows = await makeReadListed(sql)(['03260168', '04567890']);
    expect(calls).toHaveLength(1);
    const text = flat(calls[0].text);
    expect(text).toContain(
      'SELECT to_jsonb(w) AS stored, md5(w::text) AS row_hash',
    );
    expect(text).toContain('WHERE w.company_number = ANY($1::text[])');
    expect(calls[0].params).toEqual([['03260168', '04567890']]);
    // The backup holds the row as stored, not a copy the driver parsed.
    expect(rows[0].stored).toBe(stored);
    expect(rows.map((r) => r.source)).toEqual(['search', 'cqc']);
    expect(rows[0].snapshot).toEqual(held);
    expect(rows[1].snapshot.url).toBeNull();
    expect(rows[1].snapshot.reviewedUrl).toBe('https://www.club.co.uk');
  });
});

describe('makeRejectSite', () => {
  test('a row on the site is reset and loses the site, only while the whole row is as it was backed up', async () => {
    const { sql, calls } = makeFakeSql(written);
    expect(await makeRejectSite(sql)(held, trust)).toBe('reset');
    // No read of its own: the guard is the backed-up row.
    expect(calls).toHaveLength(1);
    const text = flat(calls[0].text);
    expect(text).toContain("url = NULL, status = 'none', evidence = 'none'");
    // Every column it clears is in the hash: checked_at, verified_at and the rest.
    expect(text).toContain(guard(4));
    // Kept on the row, so a later search cannot bank the site again.
    expect(text).toContain('rejected_sites = $3::jsonb');
    expect(text).toContain('reviewed_url = $1::text');
    expect(calls[0].params).toEqual([
      null,
      JSON.stringify(['https://www.club.co.uk/']),
      rejected,
      '03260168',
      held.rowHash,
    ]);
    // The walk marker stays, so the row is not walked again under this version.
    expect(text).not.toContain('walk_version');
    // A row with no address has none pinned: a site found later is no choice of the owner's.
    expect(text).toContain('url_pinned_at = NULL');
  });

  test('a row already reset only loses the site from its candidates, under the same guard', async () => {
    const { sql, calls } = makeFakeSql(written);
    expect(await makeRejectSite(sql)({ ...held, url: null }, trust)).toBe(
      'stripped',
    );
    const text = flat(calls[0].text);
    const set = text.slice(text.indexOf(' SET '), text.indexOf(' WHERE '));
    expect(set).toBe(
      ' SET reviewed_url = $1::text, candidates = $2::jsonb, rejected_sites = $3::jsonb',
    );
    expect(text).toContain(guard(4));
  });

  test('a row clean of the site is only given it to keep as rejected, under the same guard', async () => {
    // What a rejection made before rows kept their rejected sites left behind.
    const stripped = { ...clean, rejectedSites: null };
    const { sql, calls } = makeFakeSql(written);
    expect(await makeRejectSite(sql)(stripped, trust)).toBe('recorded');
    expect(calls).toHaveLength(1);
    const text = flat(calls[0].text);
    const set = text.slice(text.indexOf(' SET '), text.indexOf(' WHERE '));
    expect(set).toBe(
      ' SET reviewed_url = $1::text, rejected_sites = $2::jsonb',
    );
    expect(text).toContain(guard(3));
    expect(calls[0].params).toEqual([null, rejected, '03260168', held.rowHash]);
    const moved = makeFakeSql([]);
    expect(await makeRejectSite(moved.sql)(stripped, trust)).toBe('moved');
  });

  test('a site joins the ones the row already keeps as rejected', async () => {
    const { sql, calls } = makeFakeSql(written);
    await makeRejectSite(sql)(
      { ...clean, rejectedSites: ['other-club.example'] },
      trust,
    );
    expect(calls[0].params[1]).toBe(
      JSON.stringify(['other-club.example', 'club-trust.org']),
    );
  });

  test('nothing to change writes nothing, once the row is confirmed as backed up', async () => {
    const { sql, calls } = makeFakeSql(written);
    expect(await makeRejectSite(sql)(clean, trust)).toBe('unchanged');
    expect(calls).toHaveLength(1);
    const text = flat(calls[0].text);
    expect(text.trim()).toStartWith(
      'SELECT company_number FROM company_websites',
    );
    expect(text).toContain(
      'WHERE company_number = $1 AND md5(company_websites::text) = $2',
    );
    expect(calls[0].params).toEqual(['03260168', held.rowHash]);
  });

  test('a row clean when backed up, given the site by another job since, reports moved, not unchanged', async () => {
    const { sql, calls } = makeFakeSql([]);
    expect(await makeRejectSite(sql)(clean, trust)).toBe('moved');
    expect(flat(calls[0].text)).not.toContain('UPDATE');
  });

  test('a row another job changed since the backup reports so', async () => {
    const { sql } = makeFakeSql([]);
    expect(await makeRejectSite(sql)(held, trust)).toBe('moved');
  });

  test('a row banking no candidates writes none, not JSON null', async () => {
    const { sql, calls } = makeFakeSql(written);
    expect(
      await makeRejectSite(sql)({ ...held, candidates: null }, trust),
    ).toBe('reset');
    expect(calls[0].params.slice(0, 2)).toEqual([null, null]);
  });

  test('a row a review marked at the site is unmarked by every kind of write', async () => {
    // Reset, stripped or only recorded: the mark goes in the same guarded statement.
    for (const [snapshot, outcome] of [
      [{ ...held, reviewedUrl: trust }, 'reset'],
      [
        { ...held, url: null, reviewedUrl: 'https://club-trust.org' },
        'stripped',
      ],
      [{ ...clean, rejectedSites: null, reviewedUrl: trust }, 'recorded'],
    ] as const) {
      const { sql, calls } = makeFakeSql(written);
      expect(await makeRejectSite(sql)(snapshot, trust)).toBe(outcome);
      expect(flat(calls[0].text)).toContain('reviewed_url = $1::text');
      expect(calls[0].params[0]).toBeNull();
    }
  });

  test('a mark on another site is written back as it was', async () => {
    const other = 'https://www.club.co.uk';
    for (const snapshot of [
      { ...held, reviewedUrl: other },
      { ...held, url: null, reviewedUrl: other },
      { ...clean, rejectedSites: null, reviewedUrl: other },
    ]) {
      const { sql, calls } = makeFakeSql(written);
      await makeRejectSite(sql)(snapshot, trust);
      expect(calls[0].params[0]).toBe(other);
    }
  });

  test('a row clean of the site but still marked at it is unmarked, not reported unchanged', async () => {
    const { sql, calls } = makeFakeSql(written);
    expect(
      await makeRejectSite(sql)({ ...clean, reviewedUrl: trust }, trust),
    ).toBe('recorded');
    const text = flat(calls[0].text);
    expect(text).toContain('UPDATE company_websites SET');
    expect(text).toContain(guard(3));
    expect(calls[0].params).toEqual([null, rejected, '03260168', held.rowHash]);
  });
});
