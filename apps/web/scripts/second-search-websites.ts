/**
 * A second search for companies whose first search returned nothing that
 * names them. Takes the settled, empty search rows of active companies still
 * on the sponsor register whose stored results hold no usable site naming the
 * company, asks one or two differently worded queries each, and stores the
 * new results ahead of the old ones. It reads no page and writes no answer:
 * a row that gained a usable site has its walk marker cleared, and the
 * re-walk (rewalk-websites.ts) settles it with the proof rules it already
 * has. Each row is searched this way once. A result on a site rejected for
 * the company by hand (reject-websites.ts) is never stored again.
 *
 * Run from monorepo root:
 *   bun apps/web/scripts/second-search-websites.ts --max-rows=500
 *   bun apps/web/scripts/second-search-websites.ts --shard=3/8 --max-rows=3500
 *   bun apps/web/scripts/second-search-websites.ts --sample=300 --seed=second-search-1 --report=sample.json
 *
 * COSTS MONEY: one credit a query, at most two a company. `--max-searches`
 * defaults to twice the rows and is clamped to the worker's share of the run
 * ceiling (shard.ts); a company is started only when all its queries fit.
 *
 * `--sample` draws a seeded random sample from every worker's rows, runs and
 * pays for its searches, then reads the new sites as the re-walk would and
 * prints what it would prove. It stores nothing, and names neither new
 * column, so it runs before their migrations: it draws from rows already
 * searched again too, and leaves rejected sites out wherever rows keep them.
 * `--report` writes each sampled row's detail to a new local file.
 * `--no-render`, `--max-disclosure` and `--address-delay` apply to a sample's
 * reading, as in rewalk-websites.ts.
 *
 * Parallel workers each take one `--shard=K/N`, all with the same N.
 *
 * Env: POSTGRES_URL, SERPER_API_KEY; a sample also needs
 * COMPANIES_HOUSE_SEED_API_KEY.
 */

import { neon } from '@ss/db/client';

import { dbFingerprint } from '../src/lib/phase5/db-host.ts';
import { makeCrowdedHosts } from '../src/lib/websites/discover-sql.ts';
import type { SearchResult } from '../src/lib/websites/discover-sweep.ts';
import { tallySample } from '../src/lib/websites/second-search-report.ts';
import {
  makeBankSecondSearch,
  makeReadSettledEmpty,
} from '../src/lib/websites/second-search-sql.ts';
import {
  searchAgain,
  type SecondSearchSummary,
  storedClass,
  takeKept,
} from '../src/lib/websites/second-search.ts';
import { setGitHubOutput } from './ci-utils.ts';
import { ERROR_RATE_THRESHOLD, loadScriptEnv } from './lib/script-utils.ts';
import {
  parseSecondSearchArgs,
  type SecondSearchArgs,
} from './lib/second-search-args.ts';
import { reserveReport, runSample } from './lib/second-search-sample.ts';
import { searchCompany } from './lib/serper.ts';
import { launchRenderer } from './lib/web-render.ts';

loadScriptEnv(import.meta.url);

/** Stop the run with a usage error. */
function refuse(message: string): never {
  console.error(`  ${message}`);
  process.exit(1);
}

/** What the run was asked for; a command line it cannot read stops the run before anything is spent. */
function readArgs(): SecondSearchArgs {
  try {
    return parseSecondSearchArgs(process.argv.slice(2));
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
}
const { shard, maxRows, maxSearches, delayMs, sample } = readArgs();
/** Wait out a pause between searches. */
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const apiKey = process.env.SERPER_API_KEY;
if (!apiKey) refuse('SERPER_API_KEY is not set');
/** One query through the provider; a failure passes through whole, `charged` included. */
const search = async (query: string): Promise<SearchResult> => {
  const result = await searchCompany(query, apiKey);
  return result.ok ? { ok: true, urls: result.urls } : result;
};

const sql = neon(process.env.POSTGRES_URL as string);
console.log(
  `Second website search: db ${dbFingerprint(process.env.POSTGRES_URL)}${sample ? ' (SAMPLE, stores nothing)' : ''}`,
);
console.log(
  `  shard: ${shard.index}/${shard.count}  max-rows: ${maxRows}  max-searches: ${maxSearches}  delay: ${delayMs}ms${sample ? '  seeded sample' : ''}`,
);
const crowdedHosts = await makeCrowdedHosts(sql)();
console.log(`  crowded hosts: ${crowdedHosts.size}`);

/** The rows a run takes: settled empty rows whose stored results hold no usable site naming the company. */
const selectRows = (wanted: number) =>
  takeKept(
    makeReadSettledEmpty(sql, { shard, seed: sample?.seed }),
    (row) => storedClass(row, crowdedHosts) !== 'named',
    wanted,
  );

/** Print what the searches came to. Counts only. */
function printSearched(summary: SecondSearchSummary): void {
  console.log('\n─── summary ───');
  console.log(`  selected            : ${summary.selected}`);
  console.log(`  processed           : ${summary.processed}`);
  console.log(`  searched            : ${summary.searched}`);
  console.log(`  by_register_name    : ${summary.asked.register_name}`);
  console.log(`  by_register_town    : ${summary.asked.register_town}`);
  console.log(`  by_quoted_name      : ${summary.asked.quoted_name}`);
  console.log(`  with_new_site       : ${summary.withNewSite}`);
  console.log(`  nothing_new         : ${summary.nothingNew}`);
  console.log(`  new_sites           : ${summary.newSites}`);
  console.log(`  rejected_results    : ${summary.rejectedResults}`);
  console.log(`  banked              : ${summary.banked}`);
  console.log(`  unsearchable        : ${summary.unsearchable}`);
  console.log(`  unpersisted         : ${summary.unpersisted}`);
  console.log(`  errored             : ${summary.errored}`);
  console.log(`  credits_lost        : ${summary.creditsLost}`);
  console.log(`  stopped_early       : ${summary.stoppedEarly || 'no'}`);
  console.log(`  credits_spent       : ${summary.searched}`);
}

/** Rows below which a failure rate is too small a sample to act on. */
const MIN_GATE_SAMPLE = 25;

/** Exit non-zero when the searches stopped on credits or a failing provider, or too many rows failed. */
function gate(summary: SecondSearchSummary): void {
  if (summary.stoppedEarly === 'out_of_credits') {
    console.error('\n  Serper balance exhausted: top up before the next run.');
    process.exit(1);
  }
  if (summary.stoppedEarly === 'search_failing') {
    console.error(
      '\n  Searches failed repeatedly: check the key and the provider.',
    );
    process.exit(1);
  }
  const attempted = summary.processed - summary.unsearchable;
  if (
    attempted >= MIN_GATE_SAMPLE &&
    summary.errored / attempted > ERROR_RATE_THRESHOLD
  ) {
    console.error(
      `\n  ${summary.errored}/${attempted} rows failed (${((summary.errored / attempted) * 100).toFixed(1)}%), above the ${(ERROR_RATE_THRESHOLD * 100).toFixed(0)}% threshold; they are left for the next run.`,
    );
    process.exit(1);
  }
}

if (!sample) {
  const summary = await searchAgain(
    { maxRows, maxSearches, delayMs, dryRun: false },
    {
      selectRows,
      crowdedHosts,
      search,
      bank: makeBankSecondSearch(sql),
      sleep,
      log: (message) => console.log(message),
    },
  );
  printSearched(summary);
  // Fewer rows than asked for, every one reached and none left behind: the slice has no more.
  const drained =
    summary.selected < maxRows &&
    summary.processed === summary.selected &&
    summary.errored === 0;
  console.log(`  slice_drained       : ${drained ? 'yes' : 'no'}`);
  setGitHubOutput('searched', String(summary.searched));
  setGitHubOutput('banked', String(summary.banked));
  gate(summary);
} else {
  const chKey = process.env.COMPANIES_HOUSE_SEED_API_KEY;
  if (!chKey) refuse('COMPANIES_HOUSE_SEED_API_KEY is not set');
  const { reportFile } = sample;
  // Before anything is spent: a report that cannot be written stops the run here.
  if (reportFile) {
    try {
      reserveReport(reportFile);
    } catch {
      refuse(
        `${reportFile} cannot be created: --report takes a new file in a folder that exists`,
      );
    }
  }
  // Before anything is spent: a browser that will not start stops the run here.
  const renderer = sample.render ? await launchRenderer() : null;
  const started = Date.now();
  const run = await runSample({
    seed: sample.seed,
    size: maxRows,
    maxSearches,
    delayMs,
    addressDelayMs: sample.addressDelayMs,
    maxPaths: sample.maxPaths,
    crowdedHosts,
    selectRows,
    search,
    chKey,
    renderer,
    reportFile,
    log: (message) => console.log(message),
  }).finally(() => renderer?.close());
  const minutes = (Date.now() - started) / 60_000;
  printSearched(run.search);

  const { walk } = run;
  const tally = tallySample(run.entries);
  console.log('\n─── what the re-walk would prove ───');
  console.log(`  walked              : ${walk.processed}`);
  console.log(`  none_to_number      : ${walk.noneToNumber}`);
  console.log(`  none_to_postcode    : ${walk.noneToPostcode}`);
  console.log(`  none_to_name_place  : ${walk.noneToNameAndPlace}`);
  console.log(`  unchanged           : ${walk.unchanged}`);
  console.log(`  unreadable          : ${walk.unreadable}`);
  console.log(`  left_unread         : ${walk.leftUnread}`);
  console.log(`  addresses_paused    : ${run.addressesPaused}`);
  console.log(`  errored             : ${walk.errored}`);
  console.log(`  candidate_fetches   : ${walk.candidateFetches}`);
  console.log(`  disclosure_fetches  : ${run.disclosureFetches}`);
  console.log(`  officer_lookups     : ${walk.officerLookups}`);
  console.log(`  officer_failures    : ${walk.officerFailures}`);
  console.log(`  rendered            : ${walk.rendered}`);
  console.log(`  render_fetches      : ${run.renderFetches}`);
  console.log(`  proved_by_render    : ${walk.upgradedByRender}`);
  console.log(`  proved              : ${tally.proved}`);
  console.log(`  proved_register_name: ${tally.provedBy.register_name}`);
  console.log(`  proved_register_town: ${tally.provedBy.register_town}`);
  console.log(`  proved_quoted_name  : ${tally.provedBy.quoted_name}`);
  console.log(`  proved_stored_site  : ${tally.provedOnStoredSite}`);
  console.log(`  new_site_names_it   : ${tally.newSiteNamesCompany}`);
  console.log(`  minutes             : ${minutes.toFixed(1)}`);
  if (reportFile) console.log(`  report              : ${reportFile}`);
  gate(run.search);
}
