/**
 * A second-search sample's report: for each sampled row, what each query
 * returned, what the merge made of it and what the re-walk came to. It is a
 * local file for whoever reads the measurement, never a log line. No I/O.
 */

import { hostNamer } from './company-naming';
import type { WebsiteEvidence } from './decide';
import {
  type DiscoveryOutcome,
  MAX_CANDIDATES,
  type SecondQueryKind,
  siteOrigins,
} from './discover';
import { siteAt } from './normalise-url';
import type { RewalkDeps, RewalkRow } from './rewalk';
import {
  type SearchedRow,
  type StoredClass,
  storedClass,
} from './second-search';

/** What the re-walk came to on one sampled row. */
export type SampleOutcome =
  | {
      kind: 'proved';
      evidence: WebsiteEvidence;
      url: string;
      /** The page the proof was read on. */
      evidenceUrl: string | null;
    }
  /** Read, and nothing proved. */
  | { kind: 'none' }
  /** No site could be read. */
  | { kind: 'unreadable' }
  /** The walk reached no verdict: a request was held back, or it had not run yet. */
  | { kind: 'not_judged' }
  /** No new usable site: the row would keep the walk it had. */
  | { kind: 'not_walked' };

/** One usable site a query returned. */
type ReportedSite = {
  origin: string;
  /** The row's stored results already held the site. */
  stored: boolean;
  /** The site's domain carries a name of the company. */
  named: boolean;
};

/** One sampled row, as the report carries it. */
export type SampleEntry = {
  companyNumber: string;
  /** What the stored results held before the search. */
  storedClass: StoredClass;
  /** Each query, with the usable sites it returned in rank order. */
  queries: { kind: SecondQueryKind; query: string; sites: ReportedSite[] }[];
  /** The first usable sites of the merged results: what a walk reads. */
  mergedTop: string[];
  /** Whether the row's walk marker would be cleared. */
  rewalk: boolean;
  outcome: SampleOutcome;
};

/**
 * Stand-ins for the re-walk's writers that keep each row's outcome in memory
 * and store nothing, so a sample can run the re-walk's own loop.
 */
export function outcomeRecorder(): Pick<
  RewalkDeps,
  'upgrade' | 'markWalked' | 'markUnreadable' | 'recordStated'
> & {
  /** What the walk came to for a company; `not_judged` when it left the row as it was. */
  outcomeOf(companyNumber: string): SampleOutcome;
} {
  const outcomes = new Map<string, SampleOutcome>();
  return {
    upgrade: async (row: RewalkRow, outcome: DiscoveryOutcome) => {
      if (!outcome.url) return false;
      outcomes.set(row.companyNumber, {
        kind: 'proved',
        evidence: outcome.evidence,
        url: outcome.url,
        evidenceUrl: outcome.evidenceUrl,
      });
      return true;
    },
    markWalked: async (row) => {
      outcomes.set(row.companyNumber, { kind: 'none' });
    },
    markUnreadable: async (row) => {
      outcomes.set(row.companyNumber, { kind: 'unreadable' });
    },
    recordStated: async () => {},
    outcomeOf: (companyNumber) =>
      outcomes.get(companyNumber) ?? { kind: 'not_judged' },
  };
}

/** One sampled row's report entry; `walked` is what the re-walk came to, for a row it was given. */
export function sampleEntry(
  searched: SearchedRow,
  crowded: ReadonlySet<string>,
  walked: SampleOutcome,
): SampleEntry {
  const { row, queries, merged } = searched;
  const held = new Set(row.candidates.map((url) => siteAt(url)));
  const named = hostNamer(row);
  const rewalk = merged.newSites.length > 0;
  return {
    companyNumber: row.companyNumber,
    storedClass: storedClass(row, crowded),
    queries: queries.map(({ kind, query, urls }) => ({
      kind,
      query,
      sites: siteOrigins(urls, crowded).map((origin) => ({
        origin,
        stored: held.has(siteAt(origin)),
        named: named(new URL(origin).hostname.toLowerCase()),
      })),
    })),
    mergedTop: siteOrigins(merged.candidates, crowded).slice(0, MAX_CANDIDATES),
    rewalk,
    outcome: rewalk ? walked : { kind: 'not_walked' },
  };
}

/** What a sample's entries come to, as counts. */
export type SampleTally = {
  /** Rows a new usable site that names the company arrived for, among those a walk reads. */
  newSiteNamesCompany: number;
  /** Rows the re-walk proved a site for. */
  proved: number;
  /** Proved rows whose site each kind of query returned; a site two queries returned counts for both. */
  provedBy: Record<SecondQueryKind, number>;
  /** Proved rows whose site the row already held. */
  provedOnStoredSite: number;
};

/** Counts over a sample's entries: how far each kind of query carried a row. */
export function tallySample(entries: readonly SampleEntry[]): SampleTally {
  const tally: SampleTally = {
    newSiteNamesCompany: 0,
    proved: 0,
    provedBy: { register_name: 0, register_town: 0, quoted_name: 0 },
    provedOnStoredSite: 0,
  };
  for (const entry of entries) {
    const read = new Set(entry.mergedTop);
    const fresh = entry.queries.flatMap((query) =>
      query.sites.filter((site) => !site.stored && read.has(site.origin)),
    );
    if (fresh.some((site) => site.named)) tally.newSiteNamesCompany += 1;
    if (entry.outcome.kind !== 'proved') continue;
    tally.proved += 1;
    const site = siteAt(entry.outcome.url);
    const kinds = new Set(
      entry.queries
        .filter((query) =>
          query.sites.some((s) => !s.stored && siteAt(s.origin) === site),
        )
        .map((query) => query.kind),
    );
    for (const kind of kinds) tally.provedBy[kind] += 1;
    if (kinds.size === 0) tally.provedOnStoredSite += 1;
  }
  return tally;
}
