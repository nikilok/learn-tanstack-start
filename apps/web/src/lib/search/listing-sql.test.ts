import { describe, expect, test } from 'bun:test';

import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import { LISTING_GROUP, LISTING_JOINS, listingCountSql } from './listing-sql';

const dialect = new PgDialect();
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

describe('listingCountSql', () => {
  test('counts cards as the listing groups them, under the conditions, and stops at the limit', () => {
    const query = dialect.sqlToQuery(
      listingCountSql(
        [sql`c.sic_codes && ${sql.param(['25400'])}::text[]`, sql`h.x = ${1}`],
        401,
      ),
    );
    expect(flat(query.sql)).toBe(
      'SELECT count(*)::int AS n FROM ( SELECT 1 FROM "hmrc_skilled_workers" h ' +
        'LEFT JOIN "hmrc_company_mapping" m ON m.organisation_name = h.organisation_name ' +
        'LEFT JOIN "companies_house_profiles" c ON c.company_number = m.company_number ' +
        'WHERE c.sic_codes && $1::text[] AND h.x = $2 ' +
        'GROUP BY h.name_slug, c.company_number LIMIT $3 ) listed',
    );
    expect(query.params).toEqual([['25400'], 1, 401]);
  });

  test('no conditions count the whole register, with no WHERE', () => {
    const query = dialect.sqlToQuery(listingCountSql([], 10));
    expect(query.sql).not.toContain('WHERE');
    expect(query.params).toEqual([10]);
  });

  test('the joins and the grouping are the ones the filter conditions and the listing rely on', () => {
    expect(flat(dialect.sqlToQuery(LISTING_JOINS).sql)).toBe(
      'LEFT JOIN "hmrc_company_mapping" m ON m.organisation_name = h.organisation_name ' +
        'LEFT JOIN "companies_house_profiles" c ON c.company_number = m.company_number',
    );
    expect(dialect.sqlToQuery(LISTING_GROUP).sql).toBe(
      'GROUP BY h.name_slug, c.company_number',
    );
  });
});
