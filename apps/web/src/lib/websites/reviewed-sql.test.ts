import { describe, expect, test } from 'bun:test';

import { makeFakeSql } from './fake-sql';
import {
  makeHeldElsewhere,
  makeReadReviewed,
  makeWriteConfirmed,
  makeWriteReviewed,
} from './reviewed-sql';

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const site = 'https://www.harrowbyjoinery.co.uk';
const snapshot = {
  companyNumber: '01234567',
  rowHash: 'e3b0c44298fc1c149afbf4c8996fb924',
};

describe('makeReadReviewed', () => {
  test('reads each listed row exactly as stored, with its hash, its company’s status and its names', async () => {
    // As to_jsonb renders a row: a timestamp to the microsecond, in no time zone.
    const stored = {
      company_number: '01234567',
      url: null,
      status: 'none',
      evidence: 'none',
      source: 'search',
      candidates: [`${site}/about`],
      walked_at: '2026-10-20T03:00:00.123456',
    };
    const { sql, calls } = makeFakeSql([
      {
        stored,
        row_hash: snapshot.rowHash,
        company_status: 'active',
        company_name: 'Harrowby Joinery Ltd',
        sponsor_names: ['Harrowby Joinery Ltd t/a Harrowby Doors'],
      },
      {
        stored: {
          company_number: '07654321',
          url: site,
          reviewed_url: site,
          link_url: `${site}/en-gb`,
          rejected_sites: ['elsewhere-trading.co.uk', 7],
          status: 'verified',
          evidence: 'registry',
          source: 'cqc',
          candidates: null,
        },
        row_hash: 'c4ca4238a0b923820dcc509a6f75849b',
        company_status: null,
        company_name: '',
        sponsor_names: null,
      },
    ]);
    const rows = await makeReadReviewed(sql)(['01234567', '07654321']);
    expect(calls).toHaveLength(1);
    const text = flat(calls[0].text);
    expect(text).toContain(
      'SELECT to_jsonb(w) AS stored, md5(w::text) AS row_hash',
    );
    expect(text).toContain(
      'LEFT JOIN companies_house_profiles p ON p.company_number = w.company_number',
    );
    expect(text).toContain(
      'ARRAY(SELECT s.organisation_name FROM hmrc_company_mapping s WHERE s.company_number = w.company_number) AS sponsor_names',
    );
    expect(text).toContain('WHERE w.company_number = ANY($1::text[])');
    expect(calls[0].params).toEqual([['01234567', '07654321']]);
    // The backup holds the row as stored, not a copy the driver parsed.
    expect(rows[0].stored).toBe(stored);
    expect(rows[0]).toMatchObject({
      companyNumber: '01234567',
      rowHash: snapshot.rowHash,
      row: {
        source: 'search',
        status: 'none',
        evidence: 'none',
        url: null,
        // A row no review has confirmed, read from a row stored before the column or after.
        reviewedUrl: null,
        linkUrl: null,
        rejectedSites: [],
        candidates: [`${site}/about`],
        companyStatus: 'active',
        companyName: 'Harrowby Joinery Ltd',
        sponsorNames: ['Harrowby Joinery Ltd t/a Harrowby Doors'],
      },
    });
    // A company with no profile held has no status, and no names.
    expect(rows[1].row).toMatchObject({
      source: 'cqc',
      url: site,
      reviewedUrl: site,
      linkUrl: `${site}/en-gb`,
      // As the rejection module reads the list: strings alone.
      rejectedSites: ['elsewhere-trading.co.uk'],
      companyStatus: null,
      companyName: '',
      sponsorNames: [],
    });
  });
});

describe('makeWriteReviewed', () => {
  test('writes the site as reviewed, verified and unchecked, on the row as it was read', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '01234567' }]);
    const outcome = await makeWriteReviewed(sql)(snapshot, {
      url: site,
      linkUrl: `${site}/en-gb`,
    });
    expect(outcome).toBe('written');
    expect(calls).toHaveLength(1);
    expect(flat(calls[0].text)).toBe(
      "UPDATE company_websites SET url = $1, link_url = $2, evidence_url = NULL, status = $3, evidence = 'reviewed', confidence = $4::numeric, checked_at = NULL, failure_count = 0 WHERE company_number = $5 AND md5(company_websites::text) = $6 RETURNING company_number",
    );
    expect(calls[0].params).toEqual([
      site,
      `${site}/en-gb`,
      'verified',
      '0.800',
      '01234567',
      snapshot.rowHash,
    ]);
  });

  test('a site with no link page clears the link', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '01234567' }]);
    await makeWriteReviewed(sql)(snapshot, { url: site, linkUrl: null });
    expect(calls[0].params.slice(0, 2)).toEqual([site, null]);
  });

  test('a row changed since it was read is left alone and reported', async () => {
    const { sql } = makeFakeSql([]);
    expect(
      await makeWriteReviewed(sql)(snapshot, { url: site, linkUrl: null }),
    ).toBe('changed');
  });

  test('leaves the banked results and the walk state as they were', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '01234567' }]);
    await makeWriteReviewed(sql)(snapshot, { url: site, linkUrl: null });
    for (const column of [
      'candidates',
      'walk_version',
      'walked_at',
      'source',
      'named_url',
      'url_pinned_at',
    ]) {
      expect(calls[0].text).not.toContain(column);
    }
  });
});

describe('makeWriteConfirmed', () => {
  test('marks the url the row holds and sets the link, on the row as it was read', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '01234567' }]);
    const outcome = await makeWriteConfirmed(sql)(snapshot, {
      url: site,
      linkUrl: `${site}/en-gb`,
    });
    expect(outcome).toBe('written');
    expect(calls).toHaveLength(1);
    // The mark is the row's own url, column to column: it cannot differ from what the gate compares.
    expect(flat(calls[0].text)).toBe(
      'UPDATE company_websites SET reviewed_url = url, link_url = $1::text WHERE company_number = $2 AND md5(company_websites::text) = $3 RETURNING company_number',
    );
    expect(calls[0].params).toEqual([
      `${site}/en-gb`,
      '01234567',
      snapshot.rowHash,
    ]);
  });

  test('writes the link its plan carries, and none when the plan carries none', async () => {
    // The plan decides what link the row is left with; the statement keeps nothing of its own.
    const { sql, calls } = makeFakeSql([{ company_number: '01234567' }]);
    await makeWriteConfirmed(sql)(snapshot, { url: site, linkUrl: null });
    expect(calls[0].params[0]).toBeNull();
    expect(calls[0].text).not.toContain('coalesce');
  });

  test('a row changed since it was read is left alone and reported', async () => {
    const { sql } = makeFakeSql([]);
    expect(
      await makeWriteConfirmed(sql)(snapshot, { url: site, linkUrl: null }),
    ).toBe('changed');
  });

  test('writes nothing a sweep, an import or a walk reads the row by', async () => {
    const { sql, calls } = makeFakeSql([{ company_number: '01234567' }]);
    await makeWriteConfirmed(sql)(snapshot, { url: site, linkUrl: null });
    const assigned = flat(calls[0].text).split(' WHERE ')[0];
    for (const column of [
      ' url =',
      'status',
      'evidence',
      'confidence',
      'checked_at',
      'verified_at',
      'failure_count',
      'candidates',
      'walk_version',
      'walked_at',
      'source',
      'named_url',
      'url_pinned_at',
    ]) {
      expect(assigned).not.toContain(column);
    }
  });
});

describe('makeHeldElsewhere', () => {
  test('counts the listed sites a row of another company holds, by host', async () => {
    const { sql, calls } = makeFakeSql([
      // The same site without its www, and the site twice over.
      { url: 'https://harrowbyjoinery.co.uk' },
      { url: 'http://www.harrowbyjoinery.co.uk/contact' },
      // Rows the wide match brings back that are other sites.
      { url: 'https://shop.harrowbyjoinery.co.uk' },
      { url: 'https://www.notharrowbyjoinery.co.uk' },
      { url: 'https://www.harrowbyjoinery.co.uk.elsewhere-trading.co.uk' },
      { url: 'not a url' },
    ]);
    const held = await makeHeldElsewhere(sql)(
      [site, 'https://www.quillmere.co.uk'],
      ['01234567', '07654321'],
    );
    expect(held).toBe(1);
    expect(flat(calls[0].text)).toBe(
      'SELECT url FROM company_websites WHERE url IS NOT NULL AND company_number <> ALL($1::text[]) AND url LIKE ANY($2::text[])',
    );
    expect(calls[0].params).toEqual([
      ['01234567', '07654321'],
      ['%harrowbyjoinery.co.uk%', '%quillmere.co.uk%'],
    ]);
  });

  test('counts each site once, however many rows hold it', async () => {
    const { sql } = makeFakeSql([
      { url: 'https://www.quillmere.co.uk' },
      { url: 'https://quillmere.co.uk' },
      { url: site },
    ]);
    expect(
      await makeHeldElsewhere(sql)(
        [site, 'https://www.quillmere.co.uk'],
        ['01234567'],
      ),
    ).toBe(2);
  });

  test('asks nothing when no site is to be written', async () => {
    const { sql, calls } = makeFakeSql([{ url: site }]);
    expect(await makeHeldElsewhere(sql)([], ['01234567'])).toBe(0);
    expect(calls).toHaveLength(0);
  });
});
