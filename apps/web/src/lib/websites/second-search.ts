/**
 * A second search for settled rows whose stored results name nothing: other
 * wordings of the query, the new results merged ahead of the stored ones, and
 * the row left for the re-walk to settle. Nothing here reads a page or proves
 * a site. All I/O is injected.
 */

import { hostNamer } from './company-naming';
import {
  type SecondQuery,
  type SecondQueryKind,
  secondQueries,
  siteOrigins,
} from './discover';
import {
  type DiscoveryRow,
  SEARCH_FAILURE_STREAK,
  type SearchResult,
} from './discover-sweep';
import { siteAt } from './normalise-url';
import { isOnSite } from './rejected-site';
import type { RewalkRow } from './rewalk';

/** A settled row a second search may take: the company as discovery reads it, with the results its row stores. */
export type SecondSearchRow = Omit<DiscoveryRow, 'bankedCandidates'> & {
  /** The stored search results, in rank order. */
  candidates: string[];
  /** Sites judged by hand not to be the company's, as the row keeps them. */
  rejectedSites: string[];
};

/** What a row's stored results hold: no usable site, usable sites none of which names the company, or one that does. */
export type StoredClass = 'no_usable_result' | 'none_names_company' | 'named';

/** What a row's stored results hold, as the selection reads them. */
export function storedClass(
  row: Pick<SecondSearchRow, 'companyName' | 'sponsorNames' | 'candidates'>,
  crowded: ReadonlySet<string>,
): StoredClass {
  const usable = siteOrigins(row.candidates, crowded);
  if (usable.length === 0) return 'no_usable_result';
  const named = hostNamer(row);
  return usable.some((origin) => named(new URL(origin).hostname.toLowerCase()))
    ? 'named'
    : 'none_names_company';
}

/** Rows read per page while selecting. */
const SELECT_PAGE_ROWS = 500;

/** The first `wanted` rows a test keeps, read a page at a time until there are enough or the pages run out. */
export async function takeKept<T>(
  readPage: (offset: number, limit: number) => Promise<T[]>,
  keep: (row: T) => boolean,
  wanted: number,
  pageRows = SELECT_PAGE_ROWS,
): Promise<T[]> {
  const kept: T[] = [];
  for (let offset = 0; kept.length < wanted; offset += pageRows) {
    const page = await readPage(offset, pageRows);
    for (const row of page) {
      if (kept.length < wanted && keep(row)) kept.push(row);
    }
    if (page.length < pageRows) break;
  }
  return kept;
}

/** A row's results after a second search. */
export type Merged = {
  /** The new results ahead of the stored ones, no URL twice. */
  candidates: string[];
  /** Usable sites the row did not hold, in the order a walk reads them. */
  newSites: string[];
  /** New results left out for being on a site rejected for the company. */
  rejectedResults: number;
};

/** One new result, with the origin a walk reads it by and the site it is on. */
type Fresh = { url: string; origin: string; site: string };

/** A query's results as web pages, each with its site; anything else is dropped. */
function webResults(urls: readonly string[]): Fresh[] {
  return urls.flatMap((url) => {
    const site = siteAt(url);
    return site === null ? [] : [{ url, origin: new URL(url).origin, site }];
  });
}

/** A query's new usable sites in rank order, each by the first origin it came on. */
function newSitesOf(fresh: Fresh[], crowded: ReadonlySet<string>): Fresh[] {
  const sites: Fresh[] = [];
  const usable = siteOrigins(
    fresh.map((result) => result.url),
    crowded,
  );
  for (const origin of usable) {
    const first = fresh.find((result) => result.origin === origin);
    if (first && !sites.some((site) => site.site === first.site)) {
      sites.push(first);
    }
  }
  return sites;
}

/**
 * Merge each query's results ahead of the stored ones. Only sites the row does
 * not hold move ahead: a walk reads the first few usable sites and has read
 * the stored ones. The queries take turns, the first leading, so no query's
 * sites fill every place a walk reads. A result on a rejected site is left
 * out: banked again, a walk or a reviewer could choose it again.
 */
export function mergeResults(
  queryResults: readonly (readonly string[])[],
  stored: readonly string[],
  crowded: ReadonlySet<string>,
  rejectedSites: readonly string[] = [],
): Merged {
  const held = new Set(
    stored.flatMap((url) => {
      const site = siteAt(url);
      return site === null ? [] : [site];
    }),
  );
  let rejectedResults = 0;
  const fresh = queryResults.map((urls) =>
    webResults(urls).filter((result) => {
      if (rejectedSites.some((site) => isOnSite(result.site, site))) {
        rejectedResults += 1;
        return false;
      }
      // A site the row holds stays where it is stored.
      return !held.has(result.site);
    }),
  );
  const queues = fresh.map((results) => newSitesOf(results, crowded));
  const order: Fresh[] = [];
  while (queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      let next = queue.shift();
      // A site another query already placed does not cost this one its turn.
      while (next && order.some((site) => site.site === next?.site)) {
        next = queue.shift();
      }
      if (next) order.push(next);
    }
  }
  const all = fresh.flat();
  const lead = order.flatMap((site) =>
    all.filter((result) => result.origin === site.origin),
  );
  const candidates = [
    ...new Set([
      ...lead.map((result) => result.url),
      ...all.map((result) => result.url),
      ...stored,
    ]),
  ];
  return {
    candidates,
    newSites: order.map((site) => site.origin),
    rejectedResults,
  };
}

/** A none row as the re-walk reads it, holding the merged results. */
export function asRewalkRow(row: SecondSearchRow, merged: Merged): RewalkRow {
  return {
    companyNumber: row.companyNumber,
    companyName: row.companyName,
    sponsorNames: row.sponsorNames,
    postcode: row.postcode,
    registerTowns: row.registerTowns,
    locality: row.locality,
    evidence: 'none',
    source: 'search',
    url: null,
    candidates: merged.candidates,
    walkAttempts: 0,
  };
}

/** One query as asked, with the results it returned in rank order. */
type AskedQuery = SecondQuery & { urls: string[] };

/** A row every query was answered for, and what its results came to. */
export type SearchedRow = {
  row: SecondSearchRow;
  queries: AskedQuery[];
  merged: Merged;
};

export type SecondSearchDeps = {
  selectRows(maxRows: number): Promise<SecondSearchRow[]>;
  /** Hosts banked results name for too many companies (crowdKey form). */
  crowdedHosts: ReadonlySet<string>;
  search(query: string): Promise<SearchResult>;
  /** Store a row's merged results and stamp it searched; false when the row changed after it was read. */
  bank(row: SecondSearchRow, merged: Merged): Promise<boolean>;
  /** Told each row whose queries were all answered and, outside a dry run, stored. Absent, none is kept. */
  onSearched?(searched: SearchedRow): void;
  sleep(ms: number): Promise<void>;
  log(message: string): void;
};

export type SecondSearchConfig = {
  maxRows: number;
  /** Hard ceiling on searches, so a runaway run cannot drain the balance. */
  maxSearches: number;
  delayMs: number;
  /** Search and merge, store nothing. */
  dryRun: boolean;
};

export type SecondSearchSummary = {
  selected: number;
  /** Rows the run reached. */
  processed: number;
  /** Searches charged: the credits spent. */
  searched: number;
  /** Queries answered, by what each asked by. */
  asked: Record<SecondQueryKind, number>;
  /** Rows whose results gained a usable site the row did not hold: the re-walk's. */
  withNewSite: number;
  /** Rows searched whose results added no usable site. */
  nothingNew: number;
  /** New usable sites, over every row. */
  newSites: number;
  /** New results left out for being on a site rejected for their company. */
  rejectedResults: number;
  /** Rows stored. */
  banked: number;
  /** Names too thin to search: no credit spent. */
  unsearchable: number;
  /** Rows a search or a write failed for; left as they were, for the next run. */
  errored: number;
  /** Searches charged for a row that was then not stored. */
  creditsLost: number;
  /** Rows the database refused to store, the row having changed since it was read. */
  unpersisted: number;
  /** Set when the run stopped early: no credits, the search budget, or a failing provider. */
  stoppedEarly: false | 'out_of_credits' | 'budget' | 'search_failing';
};

/** Heartbeat interval. Counts only, never a company or a URL. */
const HEARTBEAT_ROWS = 100;

/**
 * Whether a run left its slice with nothing more to search: it took fewer
 * rows than it asked for, and every one was stored or was too thin to search.
 * A row the run reached and did not store is still to be searched: one it ran
 * out of credits on, one whose search failed, one the database refused.
 */
export function sliceDrained(
  summary: SecondSearchSummary,
  maxRows: number,
): boolean {
  return (
    summary.selected < maxRows &&
    summary.banked + summary.unsearchable === summary.selected
  );
}

/** A failed search, as the loop reads one. */
type Failed = Extract<SearchResult, { ok: false }>;

/**
 * Search a slice of rows again and store what the results came to. A row is
 * stored only when every one of its queries was answered: a partial answer
 * stamped as searched would lose the query that failed for good.
 */
export async function searchAgain(
  config: SecondSearchConfig,
  deps: SecondSearchDeps,
): Promise<SecondSearchSummary> {
  const rows = await deps.selectRows(config.maxRows);
  const summary: SecondSearchSummary = {
    selected: rows.length,
    processed: 0,
    searched: 0,
    asked: { register_name: 0, register_town: 0, quoted_name: 0 },
    withNewSite: 0,
    nothingNew: 0,
    newSites: 0,
    rejectedResults: 0,
    banked: 0,
    unsearchable: 0,
    errored: 0,
    creditsLost: 0,
    unpersisted: 0,
    stoppedEarly: false,
  };
  let failureStreak = 0;
  let asks = 0;

  for (const row of rows) {
    const queries = secondQueries(row);
    // A company is started only when all its queries fit in what is left.
    if (
      queries.length > 0 &&
      summary.searched + queries.length > config.maxSearches
    ) {
      summary.stoppedEarly = 'budget';
      break;
    }
    summary.processed += 1;
    if (summary.processed % HEARTBEAT_ROWS === 0) {
      deps.log(
        `  ${summary.processed}/${rows.length}: ${summary.searched} searched, ${summary.withNewSite} with a new site`,
      );
    }
    if (queries.length === 0) {
      summary.unsearchable += 1;
      continue;
    }

    const answered: AskedQuery[] = [];
    let failed: Failed | null = null;
    for (const query of queries) {
      if (asks > 0) await deps.sleep(config.delayMs);
      asks += 1;
      const result = await deps.search(query.query);
      if (!result.ok) {
        failed = result;
        break;
      }
      failureStreak = 0;
      summary.searched += 1;
      summary.asked[query.kind] += 1;
      answered.push({ ...query, urls: result.urls });
    }
    if (failed) {
      // A malformed 200 was still billed.
      if (failed.charged) summary.searched += 1;
      // What the row's earlier queries cost is spent again when it comes back.
      summary.creditsLost += answered.length + (failed.charged ? 1 : 0);
      if (failed.reason === 'out_of_credits') {
        summary.stoppedEarly = 'out_of_credits';
        break;
      }
      failureStreak += 1;
      if (failureStreak >= SEARCH_FAILURE_STREAK) {
        summary.stoppedEarly = 'search_failing';
        break;
      }
      summary.errored += 1;
      continue;
    }

    const merged = mergeResults(
      answered.map((query) => query.urls),
      row.candidates,
      deps.crowdedHosts,
      row.rejectedSites,
    );
    if (!config.dryRun) {
      let stored: boolean;
      try {
        // The credits are spent: one retry before the row is given up.
        stored = await deps
          .bank(row, merged)
          .catch(() => deps.bank(row, merged));
      } catch (error) {
        summary.errored += 1;
        summary.creditsLost += answered.length;
        // Reason only, never the company or a URL.
        deps.log(
          `  storing failed, credits lost: ${error instanceof Error ? error.name : 'unknown'}`,
        );
        continue;
      }
      if (!stored) {
        summary.unpersisted += 1;
        // Paid for and kept nowhere, as much as a store that failed.
        summary.creditsLost += answered.length;
        continue;
      }
      summary.banked += 1;
    }
    summary.newSites += merged.newSites.length;
    summary.rejectedResults += merged.rejectedResults;
    if (merged.newSites.length > 0) summary.withNewSite += 1;
    else summary.nothingNew += 1;
    deps.onSearched?.({ row, queries: answered, merged });
  }

  return summary;
}
