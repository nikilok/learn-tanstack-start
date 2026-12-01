// What every filter listing reads through, kept in one place so a count of
// a listing can never group or join differently from the listing itself.

import {
  companiesHouseProfiles,
  hmrcCompanyMapping,
  hmrcSkilledWorkers,
} from '@ss/db';
import { type SQL, sql } from 'drizzle-orm';

/** The joins behind the aliases the filter conditions target (lib/search/sql). */
export const LISTING_JOINS: SQL = sql`LEFT JOIN ${hmrcCompanyMapping} m ON m.organisation_name = h.organisation_name
    LEFT JOIN ${companiesHouseProfiles} c ON c.company_number = m.company_number`;

/** One card per URL: a company's case-variant register rows are one card. */
export const LISTING_GROUP: SQL = sql`GROUP BY h.name_slug, c.company_number`;

/** How many cards a nameless filter listing holds under `conds`, counted up to `limit` and no further. */
export function listingCountSql(conds: SQL[], limit: number): SQL {
  const where = conds.length
    ? sql`WHERE ${sql.join(conds, sql` AND `)}`
    : sql``;
  return sql`
    SELECT count(*)::int AS n FROM (
      SELECT 1
      FROM ${hmrcSkilledWorkers} h
      ${LISTING_JOINS}
      ${where}
      ${LISTING_GROUP}
      LIMIT ${limit}
    ) listed`;
}
