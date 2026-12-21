/**
 * Database wiring for the revalidation sweep: the factories that turn a Neon
 * client into the dependencies sweepWebsites asks for. All SQL for the sweep
 * lives here so the orchestrator stays testable without a database.
 */

import type { createClient, NeonQueryFunction } from '@ss/db/client';
import { sql as raw } from 'drizzle-orm';

import { publishableWebsiteGate } from './publishable.ts';
import type { RevalidateResult } from './revalidate.ts';
import { mergeRevalidation, TAKEN_OFF } from './revalidate.ts';
import { sponsorNamesColumnFor, sponsorNamesOf } from './sponsor-names.ts';
import { sponsorTownsColumnFor, sponsorTownsOf } from './sponsor-towns.ts';
import type { SweepRow } from './sweep.ts';

type Sql = NeonQueryFunction<false, false>;

type Db = Pick<ReturnType<typeof createClient>, 'execute'>;

/** Which rows a pass takes: unset, every row by age; set, only rows an earlier pass left in that status. */
export type SweepSelection = { status?: 'unreachable' | 'dead' };

/** A count of days as the driver returned it: null for no date, or for anything that is not a number. */
function daysOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const days = Number(value);
  return Number.isFinite(days) ? days : null;
}

/** awaitsSecondRead as the selection reads it off a row, built from the same statuses. */
const AWAITS_SECOND_READ = `(w.failure_count > 0 AND w.status NOT IN (${TAKEN_OFF.map((status) => `'${status}'`).join(', ')}))`;

/**
 * The most rows of a slice that may wait on a second read: half, rounded
 * down, so a slice of any size holds a row that does not wait and a slice of
 * one takes none that do. The other half is what lets a pass show its egress
 * works, and what keeps the rotation moving when a slice's worth of sites
 * fails twice: one origin serves hundreds of adjacent rows, and unbounded its
 * rows could be every slice for good.
 */
export function secondReadCap(maxRows: number): number {
  return Math.floor(maxRows / 2);
}

/**
 * One bounded slice: rows that wait on their second read, up to
 * secondReadCap, then oldest-checked first.
 *
 * `checked_at ASC NULLS FIRST` makes a never-checked row sort ahead of every
 * checked one, so the first passes drain the backlog the importer created and
 * subsequent passes rotate through by age. A row one failed read left as it
 * was is taken ahead of them all: unstamped it is only the oldest checked row,
 * and a slice of never-checked rows would hold its second read back while it
 * stays listed. The pass reads the rows it takes this way last (sweep.ts), and
 * one beyond the cap waits its turn: it is not read as a row that does not wait.
 *
 * The postcode comes from the profile because it is the weaker corroboration
 * when the number is absent; a company we hold no address for simply skips
 * that check. The names and places are what a `name_and_place` row's re-check
 * reads.
 */
export function makeSelectRows(sql: Sql, selection: SweepSelection = {}) {
  const status = selection.status ?? null;
  return async (maxRows: number): Promise<SweepRow[]> => {
    const rows = await sql`
      WITH waiting AS (
        SELECT w.company_number
        FROM company_websites w
        WHERE w.url IS NOT NULL
          AND (${status}::text IS NULL OR w.status = ${status})
          AND ${sql.unsafe(AWAITS_SECOND_READ)}
        ORDER BY w.checked_at ASC NULLS FIRST
        LIMIT ${secondReadCap(maxRows)}
      )
      SELECT
        w.company_number,
        w.url,
        w.status,
        w.evidence,
        w.failure_count,
        w.evidence_url,
        w.confidence,
        -- "Have we ever completed a SUCCESSFUL pass", not "is checked_at set".
        -- checked_at is stamped on failures too, from a row's second, so keying off it alone meant a
        -- row whose first night timed out was excluded from disclosure probing
        -- forever, having never actually been probed once.
        (w.checked_at IS NOT NULL
          AND w.status NOT IN ('pending', 'unreachable', 'dead')) AS ever_checked,
        (w.url_pinned_at IS NOT NULL) AS pinned,
        (EXTRACT(EPOCH FROM (now() - w.verified_at)) / 86400)::float8 AS verified_days,
        p.postal_code,
        coalesce(p.company_name, '') AS company_name,
        p.locality,
        ${sql.unsafe(sponsorNamesColumnFor('w.company_number'))},
        ${sql.unsafe(sponsorTownsColumnFor('w.company_number'))}
      FROM company_websites w
      LEFT JOIN companies_house_profiles p
        ON p.company_number = w.company_number
      WHERE w.url IS NOT NULL
        AND (${status}::text IS NULL OR w.status = ${status})
        AND (
          NOT ${sql.unsafe(AWAITS_SECOND_READ)}
          OR w.company_number IN (SELECT company_number FROM waiting)
        )
      ORDER BY ${sql.unsafe(AWAITS_SECOND_READ)} DESC, w.checked_at ASC NULLS FIRST
      LIMIT ${maxRows}
    `;
    return rows.map((r) => ({
      companyNumber: r.company_number as string,
      url: r.url as string,
      status: r.status as SweepRow['status'],
      evidence: r.evidence as SweepRow['evidence'],
      failureCount: Number(r.failure_count ?? 0),
      postcode: (r.postal_code as string | null) ?? null,
      everChecked: r.ever_checked === true,
      evidenceUrl: (r.evidence_url as string | null) ?? null,
      confidence: (r.confidence as string | null) ?? null,
      companyName: (r.company_name as string | null) ?? '',
      sponsorNames: sponsorNamesOf(r),
      registerTowns: sponsorTownsOf(r),
      locality: (r.locality as string | null) ?? null,
      pinned: r.pinned === true,
      verifiedDaysAgo: daysOrNull(r.verified_days),
    }));
  };
}

/**
 * Write one revalidation result.
 *
 * Deliberately does no reasoning. Every column is a plain assignment of a value
 * mergeRevalidation already decided, and concurrency is handled by an
 * optimistic lock rather than by conditional writes.
 *
 * The previous shape put that reasoning in SQL `CASE` expressions, and three
 * separate defects settled there across two review rounds — each one a column
 * written when it should have been left alone. None was catchable by a test,
 * because none of it was reachable without a database. Keeping this statement
 * dumb is what makes the rules testable.
 */
export function makeApplyResult(sql: Sql) {
  return async (row: SweepRow, result: RevalidateResult): Promise<boolean> => {
    const next = mergeRevalidation(
      {
        url: row.url,
        evidence: row.evidence,
        evidenceUrl: row.evidenceUrl,
        confidence: row.confidence,
      },
      result,
    );
    const updated = await sql`
      UPDATE company_websites SET
        url           = ${next.url},
        status        = ${next.status},
        evidence      = ${next.evidence},
        evidence_url  = ${next.evidenceUrl},
        confidence    = ${next.confidence}::numeric,
        failure_count = ${next.failureCount},
        checked_at    = CASE WHEN ${next.stampCheckedAt} THEN now() ELSE checked_at END,
        verified_at   = CASE
          WHEN ${next.bumpVerifiedAt} THEN now()
          WHEN ${next.clearVerifiedAt} THEN NULL
          ELSE verified_at
        END
      WHERE company_number = ${row.companyNumber}
        -- Full optimistic lock on every identity column we read, not just the
        -- URL. A slice runs for up to two hours and the registry importer can
        -- change any of them in that window — including upgrading evidence on
        -- an unchanged URL, which a url-only lock waved through and which let
        -- the sweep write back a stale tier. Anything moved under us and this
        -- writes nothing, which surfaces as lock_missed and the next pass picks
        -- the row up with fresh values.
        --
        -- This is also why there are no CASE expressions left here: the whole
        -- reconciliation is mergeRevalidation's, where it is testable.
        AND url = ${row.url}
        AND evidence = ${row.evidence}
        AND confidence IS NOT DISTINCT FROM ${row.confidence}::numeric
        -- And on its status, failure count, proof page and pin: a row another pass or an owner's edit has since moved is left alone.
        AND status = ${row.status}
        AND failure_count = ${row.failureCount}
        AND evidence_url IS NOT DISTINCT FROM ${row.evidenceUrl}::text
        AND (url_pinned_at IS NOT NULL) = ${row.pinned}::boolean
      RETURNING company_number
    `;
    return updated.length > 0;
  };
}

/** Real sleep, isolated so tests can inject an instant one. */
export function makeSleep() {
  return (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));
}

/** Coverage counters for the run summary, including the renderable figure that
 *  is the whole point of the sweep. */
export function makeCoverage(db: Db) {
  return async () => {
    const result = await db.execute(raw`
      WITH mapped AS (
        SELECT DISTINCT company_number AS cn FROM hmrc_company_mapping
        WHERE company_number IS NOT NULL
      )
      SELECT
        (SELECT count(*) FROM mapped)::int AS sponsors,
        (SELECT count(*) FROM company_websites w JOIN mapped ON mapped.cn = w.company_number
          WHERE w.status = 'verified')::int AS identified,
        -- The company page's own gate, by reference, so publishing a tier or a
        -- slice of one moves this number with it. Counting every fetched row
        -- regardless of tier reported 1,581 renderable when the site was
        -- showing 324. Unaliased: the gate names "company_websites".
        (SELECT count(*) FROM company_websites JOIN mapped ON mapped.cn = company_websites.company_number
          WHERE ${publishableWebsiteGate()})::int AS renderable,
        (SELECT count(*) FROM company_websites WHERE status = 'dead')::int AS dead_total,
        (SELECT count(*) FROM company_websites WHERE checked_at IS NULL)::int AS never_checked
    `);
    const r = result.rows[0] as Record<string, unknown>;
    return {
      sponsors: Number(r.sponsors),
      identified: Number(r.identified),
      renderable: Number(r.renderable),
      deadTotal: Number(r.dead_total),
      neverChecked: Number(r.never_checked),
    };
  };
}
