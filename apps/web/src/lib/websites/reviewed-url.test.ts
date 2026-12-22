import { describe, expect, test } from 'bun:test';

import { makeRefreshReviewedUrls, REVIEWED_URL_ROWS_SQL } from './reviewed-url';

/** One line per statement, so assertions read the SQL rather than its layout. */
function flat(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** A query stub: the select answers with `rows`, the write with `written`; each call is recorded. */
function stubQuery(
  rows: Record<string, unknown>[],
  written: Record<string, unknown>[] = [],
) {
  const calls: { text: string; params?: unknown[] }[] = [];
  const query = async (text: string, params?: unknown[]) => {
    calls.push({ text: flat(text), params });
    return params ? written : rows;
  };
  return { calls, query };
}

/** A selected row: a company, the url it holds and the url a review confirmed. */
const row = (companyNumber: string, url: string, reviewedUrl: string) => ({
  company_number: companyNumber,
  url,
  reviewed_url: reviewedUrl,
});

const site = 'https://www.harrowbyjoinery.co.uk';

describe('REVIEWED_URL_ROWS_SQL', () => {
  test('reads only the rows whose reviewed url is no longer their url', () => {
    // A row still at its reviewed url needs nothing, and is most of them.
    expect(flat(REVIEWED_URL_ROWS_SQL)).toBe(
      'SELECT company_number, url, reviewed_url FROM company_websites WHERE reviewed_url IS NOT NULL AND url IS NOT NULL AND reviewed_url <> url',
    );
  });
});

describe('makeRefreshReviewedUrls', () => {
  const rows = [
    row('01', 'https://harrowbyjoinery.co.uk', site), // the sweep dropped the www
    row('02', 'http://www.quillmere.co.uk', 'https://www.quillmere.co.uk'), // and took the http form
    row('03', 'https://www.elsewhere-trading.co.uk', site), // moved to another site
    row('04', `${site}/branches/north`, `${site}/branches/south`), // another page of the host
    row(
      '05',
      `http://harrowbyjoinery.co.uk/branches/north`,
      `${site}/branches/north`,
    ), // the same page, respelt
  ];

  test('carries the mark to another spelling of the same site and leaves a row on another site', async () => {
    const { calls, query } = stubQuery(rows, [
      { company_number: '01' },
      { company_number: '02' },
      { company_number: '05' },
    ]);
    expect(await makeRefreshReviewedUrls(query)(false)).toBe(3);
    expect(calls).toHaveLength(2);
    expect(calls[1].text).toBe(
      'UPDATE company_websites w SET reviewed_url = v.url FROM unnest($1::text[], $2::text[], $3::text[]) AS v(company_number, url, reviewed_url) WHERE w.company_number = v.company_number AND w.url = v.url AND w.reviewed_url = v.reviewed_url RETURNING w.company_number',
    );
    expect(calls[1].params).toEqual([
      ['01', '02', '05'],
      [
        'https://harrowbyjoinery.co.uk',
        'http://www.quillmere.co.uk',
        'http://harrowbyjoinery.co.uk/branches/north',
      ],
      [site, 'https://www.quillmere.co.uk', `${site}/branches/north`],
    ]);
  });

  test('counts the rows written, not the rows asked: one another writer moved since is left', async () => {
    const { query } = stubQuery(rows, [{ company_number: '01' }]);
    expect(await makeRefreshReviewedUrls(query)(false)).toBe(1);
  });

  test('a dry run counts what a live run would carry and writes nothing', async () => {
    const { calls, query } = stubQuery(rows);
    expect(await makeRefreshReviewedUrls(query)(true)).toBe(3);
    expect(calls).toHaveLength(1);
  });

  test('writes nothing when no row has another spelling of its site', async () => {
    const { calls, query } = stubQuery([rows[2], rows[3]]);
    expect(await makeRefreshReviewedUrls(query)(false)).toBe(0);
    expect(calls).toHaveLength(1);
    const none = stubQuery([]);
    expect(await makeRefreshReviewedUrls(none.query)(false)).toBe(0);
    expect(none.calls).toHaveLength(1);
  });

  test('a failed read or write throws: the run that calls it says so', async () => {
    const failing = async () => {
      throw new Error('the database is down');
    };
    await expect(makeRefreshReviewedUrls(failing)(false)).rejects.toThrow(
      'the database is down',
    );
  });
});
