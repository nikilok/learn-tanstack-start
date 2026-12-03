/**
 * One run of applying reviewed sites: every listed row planned as it reads
 * now, its homepage read, and, when applying, every row to be changed backed
 * up before any is written. The database and the fetcher are passed in.
 */

import {
  holdOf,
  linkHolds,
  type PageHold,
  type ReviewedEntry,
  type ReviewedPage,
  type ReviewedRow,
  type ReviewedWrite,
  type RowRefusal,
  refusalOf,
  siteHost,
} from './reviewed';

/** A listed row as read: exactly as stored, for the backup, its hash, and what the checks read. */
export type ListedReviewed = {
  companyNumber: string;
  stored: Record<string, unknown>;
  /** `md5(row::text)` when it was read. */
  rowHash: string;
  row: ReviewedRow;
};

/** What a listed site came to: written, or why it was left alone. */
type ReviewedOutcome = 'ready' | 'missing' | RowRefusal | PageHold;

/** How many listed sites came to each outcome. */
type ReviewedCounts = Record<string, number>;

/** One listed site's outcome, for the run's own report file. */
type ReviewedResult = {
  companyNumber: string;
  outcome: ReviewedOutcome;
  /** A listed link page that was not kept. */
  linkDropped: boolean;
};

/** The rows a write is planned for, each write, and every listed site's outcome. */
export type ReviewedPlan = {
  rows: ListedReviewed[];
  writes: Map<string, ReviewedWrite>;
  results: ReviewedResult[];
  planned: ReviewedCounts;
};

export type PlanDeps = {
  read(companyNumbers: readonly string[]): Promise<ListedReviewed[]>;
  /** Hosts discovery treats as directories. */
  crowdedHosts: ReadonlySet<string>;
  /** Fetch a homepage, trying host and scheme variants. */
  fetchSite(url: string): Promise<ReviewedPage>;
  /** Fetch one exact page. */
  fetchPage(url: string): Promise<ReviewedPage>;
  /** Pause before each fetch. */
  sleep(ms: number): Promise<void>;
  delayMs: number;
};

/** A fetch whose failure, thrown or returned, is a page that could not be read. */
async function read(fetch: () => Promise<ReviewedPage>): Promise<ReviewedPage> {
  try {
    return await fetch();
  } catch {
    return { ok: false };
  }
}

/** Sites listed for more than one company, a site being its host whatever the `www.`. */
export function sharedInList(entries: readonly ReviewedEntry[]): number {
  const companies = new Map<string, number>();
  for (const { url } of entries) {
    const site = siteHost(url);
    companies.set(site, (companies.get(site) ?? 0) + 1);
  }
  return [...companies.values()].filter((count) => count > 1).length;
}

/** Read the listed rows and each passing site's homepage, and plan the writes; nothing is written. */
export async function planReviewed(
  entries: readonly ReviewedEntry[],
  deps: PlanDeps,
): Promise<ReviewedPlan> {
  const listed = await deps.read(entries.map((e) => e.companyNumber));
  const byNumber = new Map(listed.map((r) => [r.companyNumber, r]));
  const rows: ListedReviewed[] = [];
  const writes = new Map<string, ReviewedWrite>();
  const results: ReviewedResult[] = [];
  const planned: ReviewedCounts = {
    ready: 0,
    link_dropped: 0,
    missing: 0,
    not_search: 0,
    taken: 0,
    inactive: 0,
    not_stored: 0,
    not_named: 0,
    unread: 0,
    directory: 0,
    served_elsewhere: 0,
    holding_page: 0,
    thin: 0,
  };
  for (const entry of entries) {
    const found = byNumber.get(entry.companyNumber);
    let outcome: ReviewedOutcome = 'missing';
    let linkDropped = false;
    if (found) {
      outcome = refusalOf(found.row, entry, deps.crowdedHosts) ?? 'ready';
      // Only a site its row still admits is fetched.
      if (outcome === 'ready') {
        await deps.sleep(deps.delayMs);
        const home = await read(() => deps.fetchSite(entry.url));
        outcome = holdOf(found.row, home) ?? 'ready';
      }
      if (outcome === 'ready') {
        let linkUrl = entry.linkUrl;
        if (linkUrl !== null) {
          await deps.sleep(deps.delayMs);
          const link = linkUrl;
          const page = await read(() => deps.fetchPage(link));
          // A link that does not hold is dropped; the site is still written.
          if (!linkHolds(entry.url, page)) {
            linkUrl = null;
            linkDropped = true;
            planned.link_dropped += 1;
          }
        }
        rows.push(found);
        writes.set(entry.companyNumber, { url: entry.url, linkUrl });
      }
    }
    planned[outcome] += 1;
    results.push({ companyNumber: entry.companyNumber, outcome, linkDropped });
  }
  return { rows, writes, results, planned };
}

/** What writing one planned row did. */
export type WriteOutcome = 'written' | 'changed';

/** What applying a plan came to. */
export type Applied = {
  applied: ReviewedCounts;
  /** Rows the backup holds; 0 when none was taken. */
  backedUp: number;
  /** Why the run failed, if it did. */
  failure: string | null;
};

/** An error's text with a row's company number and site taken out, as a run may print it. */
function redacted(error: unknown, companyNumber: string, url: string): string {
  let text =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  text = text.split(companyNumber).join('<company>');
  const host = siteHost(url);
  if (host) text = text.split(host).join('<host>');
  return text;
}

/** Back the planned rows up, then write each; a failed backup writes nothing, a write that throws stops the run with its counts, and a row changed since it was read fails it. */
export async function applyReviewed(
  plan: ReviewedPlan,
  deps: {
    /** Writes every row as stored, or throws having written nothing. */
    backup: (stored: Record<string, unknown>[]) => Promise<void>;
    write: (
      row: { companyNumber: string; rowHash: string },
      write: ReviewedWrite,
    ) => Promise<WriteOutcome>;
  },
): Promise<Applied> {
  const applied: ReviewedCounts = {
    written: 0,
    changed: 0,
    failed: 0,
    not_attempted: 0,
  };
  if (plan.rows.length === 0) return { applied, backedUp: 0, failure: null };
  try {
    await deps.backup(plan.rows.map((r) => r.stored));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    applied.not_attempted = plan.rows.length;
    return {
      applied,
      backedUp: 0,
      failure: `nothing was written, as the backup failed: ${reason}`,
    };
  }
  const backedUp = plan.rows.length;
  for (const [index, { companyNumber, rowHash }] of plan.rows.entries()) {
    const write = plan.writes.get(companyNumber);
    try {
      if (!write) throw new Error('no write was planned for a backed-up row');
      applied[await deps.write({ companyNumber, rowHash }, write)] += 1;
    } catch (error) {
      // Earlier rows stay written: the counts say how far the run got.
      applied.failed = 1;
      applied.not_attempted = plan.rows.length - index - 1;
      return {
        applied,
        backedUp,
        failure: `a write failed and the run stopped: ${redacted(error, companyNumber, write?.url ?? '')}`,
      };
    }
  }
  // A changed row was not written: what runs next must not take it as done.
  const failure =
    applied.changed > 0
      ? 'rows changed since they were read were left; plan again and apply with a new --backup'
      : null;
  return { applied, backedUp, failure };
}
