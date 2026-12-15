/**
 * Database wiring for the second search. The one write is guarded on the row
 * still being the empty search row that was read, never yet searched again,
 * so a row another job changed meanwhile is left alone.
 */

import type { NeonQueryFunction } from '@ss/db/client';

import { rejectedSitesOf } from './rejected-site';
import { CURRENT_WALK_VERSION } from './rewalk';
import type { Merged, SecondSearchRow } from './second-search';
import { type Shard, WHOLE_SET } from './shard';
import { SPONSOR_NAMES_COLUMN, sponsorNamesOf } from './sponsor-names';
import { SPONSOR_TOWNS_COLUMN, sponsorTownsOf } from './sponsor-towns';

type Sql = NeonQueryFunction<false, false>;

/** Which settled rows to read. */
export type SecondSearchSelection = {
  shard?: Shard;
  /** A seeded random order over every worker's rows, for a measurement that stores nothing. */
  seed?: string;
};

/**
 * The rows a second search reads: empty search rows the current walk has
 * read, for an active company still on the sponsor register. A row the walk
 * has yet to read may still be settled from what it stores, at no credit.
 * Constant SQL text, interpolated raw; the row is `w`, its profile `p`.
 */
const SETTLED_EMPTY = `w.source = 'search' AND w.status = 'none'
  AND w.evidence = 'none' AND w.url IS NULL
  AND w.walk_version = ${CURRENT_WALK_VERSION}
  AND p.company_status = 'active'
  AND coalesce(p.company_name, '') <> ''
  AND EXISTS (
    SELECT 1 FROM hmrc_company_mapping s
    JOIN hmrc_skilled_workers h ON h.organisation_name = s.organisation_name
    WHERE s.company_number = w.company_number
  )`;

/** Rows from the database, typed. */
function toRows(rows: Record<string, unknown>[]): SecondSearchRow[] {
  return rows.map((r) => ({
    companyNumber: r.company_number as string,
    companyName: (r.company_name as string | null) ?? '',
    sponsorNames: sponsorNamesOf(r),
    town: (r.town as string | null) ?? '',
    postcode: (r.postal_code as string | null) ?? null,
    registerTowns: sponsorTownsOf(r),
    locality: (r.locality as string | null) ?? null,
    candidates: Array.isArray(r.candidates)
      ? r.candidates.filter((url): url is string => typeof url === 'string')
      : [],
    rejectedSites: rejectedSitesOf(r.rejected_sites),
  }));
}

/**
 * One page of the rows a second search may take, before the stored results
 * are read for a name: in company-number order, sliced by the same bucket as
 * discovery, and never a row already searched again. A seeded read orders
 * every such row at random instead.
 */
export function makeReadSettledEmpty(
  sql: Sql,
  selection: SecondSearchSelection = {},
) {
  const shard = selection.shard ?? WHOLE_SET;
  return async (offset: number, limit: number): Promise<SecondSearchRow[]> => {
    if (selection.seed) {
      // No marker predicate, and the rejected sites read off the row as JSON, absent or not: a measurement runs before either column's migration.
      return toRows(
        await sql`
          SELECT w.company_number, w.candidates,
            to_jsonb(w)->'rejected_sites' AS rejected_sites,
            coalesce(p.company_name, '') AS company_name,
            coalesce(nullif(p.locality, ''), p.address_line_2, '') AS town,
            p.locality, p.postal_code,
            ${sql.unsafe(SPONSOR_NAMES_COLUMN)},
            ${sql.unsafe(SPONSOR_TOWNS_COLUMN)}
          FROM company_websites w
          JOIN companies_house_profiles p USING (company_number)
          WHERE ${sql.unsafe(SETTLED_EMPTY)}
          ORDER BY md5(w.company_number || ${selection.seed}::text), w.company_number
          LIMIT ${limit} OFFSET ${offset}
        `,
      );
    }
    return toRows(
      await sql`
        SELECT w.company_number, w.candidates, w.rejected_sites,
          coalesce(p.company_name, '') AS company_name,
          coalesce(nullif(p.locality, ''), p.address_line_2, '') AS town,
          p.locality, p.postal_code,
          ${sql.unsafe(SPONSOR_NAMES_COLUMN)},
          ${sql.unsafe(SPONSOR_TOWNS_COLUMN)}
        FROM company_websites w
        JOIN companies_house_profiles p USING (company_number)
        WHERE ${sql.unsafe(SETTLED_EMPTY)}
          AND w.second_searched_at IS NULL
          AND mod(
            ('x' || left(md5(w.company_number), 7))::bit(28)::int,
            ${shard.count}::int
          ) = ${shard.index}::int
        ORDER BY w.company_number
        LIMIT ${limit} OFFSET ${offset}
      `,
    );
  };
}

/**
 * Store a row's merged results and stamp it searched again. The walk marker
 * is cleared only where the results gained a usable site the row did not
 * hold, so the re-walk reads the row again; a row that gained none keeps the
 * walk it had. A row given another rejected site since it was read is left:
 * its merge may hold that site.
 */
export function makeBankSecondSearch(sql: Sql) {
  return async (row: SecondSearchRow, merged: Merged): Promise<boolean> => {
    const rewalk = merged.newSites.length > 0;
    const updated = await sql`
      UPDATE company_websites SET
        candidates         = ${JSON.stringify(merged.candidates)}::jsonb,
        second_searched_at = now(),
        walk_version       = CASE WHEN ${rewalk}::boolean
          THEN NULL ELSE walk_version END,
        walk_attempts      = CASE WHEN ${rewalk}::boolean
          THEN 0 ELSE walk_attempts END
      WHERE company_number = ${row.companyNumber}
        AND source = 'search' AND status = 'none' AND evidence = 'none'
        AND url IS NULL AND second_searched_at IS NULL
        AND coalesce(rejected_sites, '[]'::jsonb)
          = ${JSON.stringify(row.rejectedSites)}::jsonb
      RETURNING company_number
    `;
    return updated.length > 0;
  };
}
