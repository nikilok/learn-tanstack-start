/**
 * The url a review accepted as the company's site, stored beside the row it
 * was confirmed on. The publish gate reads it only while it still equals the
 * row's url, so a writer that moves the row to another site ends it and has
 * nothing to clear. Every sweep run carries it to the url the row holds now
 * when the two spell one site (sweep-websites.ts).
 */

import { isSameSite } from './normalise-url';

/** Every row whose reviewed url is no longer its url. */
export const REVIEWED_URL_ROWS_SQL = `
  SELECT company_number, url, reviewed_url
  FROM company_websites
  WHERE reviewed_url IS NOT NULL AND url IS NOT NULL AND reviewed_url <> url`;

type Query = (
  text: string,
  params?: unknown[],
) => Promise<Record<string, unknown>[]>;

/**
 * Carry each reviewed url to its row's url where the two are one site, leaving
 * a row that holds another site as it is. Returns how many rows moved; a dry
 * run counts them and writes nothing.
 */
export function makeRefreshReviewedUrls(query: Query) {
  return async (dryRun: boolean): Promise<number> => {
    const moved = (await query(REVIEWED_URL_ROWS_SQL)).filter((row) =>
      isSameSite(row.reviewed_url as string, row.url as string),
    );
    if (dryRun || moved.length === 0) return moved.length;
    // Only a row still as it was read: one another writer has moved since is left.
    const written = await query(
      `UPDATE company_websites w SET reviewed_url = v.url
  FROM unnest($1::text[], $2::text[], $3::text[]) AS v(company_number, url, reviewed_url)
  WHERE w.company_number = v.company_number
    AND w.url = v.url AND w.reviewed_url = v.reviewed_url
  RETURNING w.company_number`,
      [
        moved.map((row) => row.company_number),
        moved.map((row) => row.url),
        moved.map((row) => row.reviewed_url),
      ],
    );
    return written.length;
  };
}
