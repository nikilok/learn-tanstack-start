/**
 * A seeded sample of the second search. The searches are run and paid for,
 * the rows that gained a usable site go through the re-walk's own loop, and
 * nothing is stored: the walk's writers are recorders. The per-row detail
 * goes to a local file, written once the searches are paid for and again
 * when the walk is done.
 */

import { closeSync, openSync, writeFileSync } from 'node:fs';

import type {
  DiscoveryDeps,
  SearchResult,
} from '../../src/lib/websites/discover-sweep.ts';
import {
  type RewalkSummary,
  rewalkWebsites,
} from '../../src/lib/websites/rewalk.ts';
import {
  outcomeRecorder,
  type SampleEntry,
  type SampleOutcome,
  sampleEntry,
} from '../../src/lib/websites/second-search-report.ts';
import {
  asRewalkRow,
  searchAgain,
  type SearchedRow,
  type SecondSearchRow,
  type SecondSearchSummary,
} from '../../src/lib/websites/second-search.ts';
import { makeOfficerLookup } from './ch-officers.ts';
import { paceByAddress } from './web-fetch.ts';
import type { Renderer } from './web-render.ts';
import {
  probeOrigin,
  renderCandidate,
  walkDisclosure,
} from './website-probe.ts';

export type SampleOptions = {
  seed: string;
  /** Companies to sample. */
  size: number;
  /** Hard ceiling on searches. */
  maxSearches: number;
  delayMs: number;
  /** Least time between two requests to one hosting address. */
  addressDelayMs: number;
  /** Fixed disclosure paths the walk reads. */
  maxPaths: number;
  crowdedHosts: ReadonlySet<string>;
  /** The seeded rows, already narrowed to those a second search takes. */
  selectRows(maxRows: number): Promise<SecondSearchRow[]>;
  search(query: string): Promise<SearchResult>;
  /** Companies House key, for the walk's officer lookups. */
  chKey: string;
  /** The browser silent candidates are read again in; null reads none. */
  renderer: Renderer | null;
  /** Where the per-row detail goes; absent, only the counts are kept. */
  reportFile?: string;
  log(message: string): void;
};

export type SampleRun = {
  search: SecondSearchSummary;
  walk: RewalkSummary;
  entries: SampleEntry[];
  disclosureFetches: number;
  renderFetches: number;
  /** Hosting addresses that stopped answering and were left alone. */
  addressesPaused: number;
};

/** Claim the report's path before anything is spent: a new file, in a folder that exists. */
export function reserveReport(file: string): void {
  closeSync(openSync(file, 'wx'));
}

/** Search the sample, then walk the rows that gained a usable site; store nothing. */
export async function runSample(options: SampleOptions): Promise<SampleRun> {
  const { crowdedHosts, delayMs, log } = options;
  /** Wait out a pause between requests. */
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const searched: SearchedRow[] = [];
  const search = await searchAgain(
    {
      maxRows: options.size,
      maxSearches: options.maxSearches,
      delayMs,
      dryRun: true,
    },
    {
      selectRows: options.selectRows,
      crowdedHosts,
      search: options.search,
      bank: () => Promise.reject(new Error('a sample stores nothing')),
      onSearched: (row) => searched.push(row),
      sleep,
      log,
    },
  );

  /** The report as it stands, each walked row with what the walk came to. */
  const entriesWith = (outcomeOf: (companyNumber: string) => SampleOutcome) =>
    searched.map((row) =>
      sampleEntry(row, crowdedHosts, outcomeOf(row.row.companyNumber)),
    );
  /** Write the report file, when one was asked for. */
  const save = (entries: SampleEntry[]) => {
    if (!options.reportFile) return;
    writeFileSync(
      options.reportFile,
      JSON.stringify(
        { seed: options.seed, creditsSpent: search.searched, entries },
        null,
        1,
      ),
    );
  };
  // The searches are paid for: kept before the long read of their sites.
  save(entriesWith(() => ({ kind: 'not_judged' })));

  let disclosureFetches = 0;
  let renderFetches = 0;
  // Before any page is asked for: every request waits its turn at its address.
  const gate = paceByAddress(options.addressDelayMs, log);
  const walkOptions = {
    maxPaths: options.maxPaths,
    crowded: crowdedHosts,
    delayMs,
  };
  const { renderer } = options;
  const render: DiscoveryDeps['render'] = renderer
    ? (row, base) =>
        renderCandidate(row, base, renderer, {
          ...walkOptions,
          onFetch: () => {
            renderFetches += 1;
          },
        })
    : undefined;
  const toWalk = searched.filter((row) => row.merged.newSites.length > 0);
  const recorder = outcomeRecorder();
  // Not a dry run: the writers are recorders, which is how each row's outcome is read.
  const walk = await rewalkWebsites(
    { maxRows: toWalk.length, delayMs, dryRun: false },
    {
      selectRows: async () =>
        toWalk.map(({ row, merged }) => asRewalkRow(row, merged)),
      crowdedHosts,
      probe: (row, url) => probeOrigin(row, url, crowdedHosts),
      officers: makeOfficerLookup({ apiKey: options.chKey, workers: 1 }),
      walkDisclosure: (row, base) =>
        walkDisclosure(row, base, {
          ...walkOptions,
          onFetch: () => {
            disclosureFetches += 1;
          },
        }),
      render,
      upgrade: recorder.upgrade,
      markWalked: recorder.markWalked,
      markUnreadable: recorder.markUnreadable,
      recordStated: recorder.recordStated,
      heldRequests: gate.heldRequests,
      sleep,
      log,
    },
  );
  const entries = entriesWith(recorder.outcomeOf);
  save(entries);
  return {
    search,
    walk,
    entries,
    disclosureFetches,
    renderFetches,
    addressesPaused: gate.paused(),
  };
}
