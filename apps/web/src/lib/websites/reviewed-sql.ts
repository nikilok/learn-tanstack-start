/**
 * Database wiring for applying reviewed sites. Each write holds only for the
 * whole row still hashing as it did when it was read, so a row another job
 * changed since, in any column, is left alone and reported as changed.
 */

import type { NeonQueryFunction } from '@ss/db/client';

import { evidenceConfidence, statusForEvidence } from './decide';
import { rejectedSitesOf } from './rejected-site';
import { type ReviewedWrite, siteHost } from './reviewed';
import type { ListedReviewed, WriteOutcome } from './reviewed-run';
import { sponsorNamesColumnFor, sponsorNamesOf } from './sponsor-names';

type Sql = NeonQueryFunction<false, false>;

/** Read the listed rows as stored now, each with its hash, its company's status and its names. */
export function makeReadReviewed(sql: Sql) {
  return async (
    companyNumbers: readonly string[],
  ): Promise<ListedReviewed[]> => {
    // to_jsonb keeps each column as stored: a timestamp to the microsecond, in no time zone.
    const rows = await sql`
      SELECT to_jsonb(w) AS stored, md5(w::text) AS row_hash,
        p.company_status, coalesce(p.company_name, '') AS company_name,
        ${sql.unsafe(sponsorNamesColumnFor('w.company_number'))}
      FROM company_websites w
      LEFT JOIN companies_house_profiles p
        ON p.company_number = w.company_number
      WHERE w.company_number = ANY(${companyNumbers}::text[])
    `;
    return rows.map((r) => {
      const stored = r.stored as Record<string, unknown>;
      return {
        companyNumber: stored.company_number as string,
        stored,
        rowHash: r.row_hash as string,
        row: {
          source: stored.source as string,
          status: stored.status as string,
          evidence: stored.evidence as string,
          url: (stored.url as string | null) ?? null,
          reviewedUrl: (stored.reviewed_url as string | null) ?? null,
          linkUrl: (stored.link_url as string | null) ?? null,
          rejectedSites: rejectedSitesOf(stored.rejected_sites),
          candidates: stored.candidates,
          companyStatus: (r.company_status as string | null) ?? null,
          companyName: (r.company_name as string | null) ?? '',
          sponsorNames: sponsorNamesOf(r),
        },
      };
    });
  };
}

/** Write one reviewed site from the row's snapshot, unchecked. */
export function makeWriteReviewed(sql: Sql) {
  return async (
    row: { companyNumber: string; rowHash: string },
    write: ReviewedWrite,
  ): Promise<WriteOutcome> => {
    const updated = await sql`
      UPDATE company_websites SET
        url           = ${write.url},
        link_url      = ${write.linkUrl},
        evidence_url  = NULL,
        status        = ${statusForEvidence('reviewed')},
        evidence      = 'reviewed',
        confidence    = ${evidenceConfidence('reviewed').toFixed(3)}::numeric,
        checked_at    = NULL,
        failure_count = 0
      WHERE company_number = ${row.companyNumber}
        AND md5(company_websites::text) = ${row.rowHash}
      RETURNING company_number
    `;
    return updated.length > 0 ? 'written' : 'changed';
  };
}

/** Mark the site a row holds as confirmed, and leave it the link its plan carries; nothing else of the row is written. */
export function makeWriteConfirmed(sql: Sql) {
  return async (
    row: { companyNumber: string; rowHash: string },
    write: ReviewedWrite,
  ): Promise<WriteOutcome> => {
    const updated = await sql`
      UPDATE company_websites SET
        reviewed_url = url,
        link_url     = ${write.linkUrl}::text
      WHERE company_number = ${row.companyNumber}
        AND md5(company_websites::text) = ${row.rowHash}
      RETURNING company_number
    `;
    return updated.length > 0 ? 'written' : 'changed';
  };
}

/** How many of the given sites a row of another company already holds, a site being its host whatever the `www.`. */
export function makeHeldElsewhere(sql: Sql) {
  return async (
    urls: readonly string[],
    companyNumbers: readonly string[],
  ): Promise<number> => {
    const sites = new Set(urls.map(siteHost).filter(Boolean));
    if (sites.size === 0) return 0;
    // A wide match the hosts are then read from: one rule for what a site is.
    const rows = await sql`
      SELECT url FROM company_websites
      WHERE url IS NOT NULL
        AND company_number <> ALL(${companyNumbers}::text[])
        AND url LIKE ANY(${[...sites].map((site) => `%${site}%`)}::text[])
    `;
    const held = new Set(
      rows.map((r) => siteHost(r.url as string)).filter((s) => sites.has(s)),
    );
    return held.size;
  };
}
