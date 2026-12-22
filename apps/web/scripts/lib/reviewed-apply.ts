/**
 * One run of the reviewed-sites script, its files, database and fetcher
 * passed in: the script itself only wires these up.
 */

import {
  applyReviewed,
  CONFIRMING,
  FILLING,
  type PlanDeps,
  planReviewed,
  sharedInList,
  type WriteOutcome,
} from '../../src/lib/websites/reviewed-run.ts';
import {
  parseConfirmed,
  parseReviewed,
  type ReviewedWrite,
} from '../../src/lib/websites/reviewed.ts';
import type { ReviewedArgs } from './reviewed-args.ts';

export type RunDeps = Omit<PlanDeps, 'crowdedHosts' | 'delayMs'> & {
  /** Whether a file is already there. */
  exists(path: string): Promise<boolean>;
  /** The list file's JSON. */
  readList(path: string): Promise<unknown>;
  /** Hosts discovery treats as directories, read when the list has passed. */
  crowdedHosts(): Promise<ReadonlySet<string>>;
  /** How many of the given sites a row of another company already holds. */
  heldElsewhere(
    urls: readonly string[],
    companyNumbers: readonly string[],
  ): Promise<number>;
  /** A backup writer for one new file. */
  backupTo(path: string): (stored: Record<string, unknown>[]) => Promise<void>;
  write(
    row: { companyNumber: string; rowHash: string },
    write: ReviewedWrite,
  ): Promise<WriteOutcome>;
  /** Mark the site a row holds as confirmed. */
  confirm(
    row: { companyNumber: string; rowHash: string },
    write: ReviewedWrite,
  ): Promise<WriteOutcome>;
  /** Write the run's report to a new file. */
  writeReport(path: string, text: string): Promise<void>;
  log(message: string): void;
  error(message: string): void;
};

/** Run the script as asked: plan, and write only when applying. Resolves to its exit code; prints counts only. */
export async function runReviewed(
  args: ReviewedArgs,
  deps: RunDeps,
): Promise<number> {
  // Before anything is read: neither file is ever written over.
  for (const file of [args.backup, args.report]) {
    if (file && (await deps.exists(file))) {
      deps.error(`${file} already exists; use a new path`);
      return 1;
    }
  }
  const parse = args.confirm ? parseConfirmed : parseReviewed;
  const entries = parse(await deps.readList(args.list));
  if (typeof entries === 'string') {
    deps.error(entries);
    return 1;
  }
  const plan = await planReviewed(
    entries,
    {
      read: deps.read,
      // Read only where a row's banked results are: a confirmed site is the row's own.
      crowdedHosts: args.confirm ? new Set() : await deps.crowdedHosts(),
      fetchSite: deps.fetchSite,
      fetchPage: deps.fetchPage,
      sleep: deps.sleep,
      delayMs: args.delayMs,
    },
    args.confirm ? CONFIRMING : FILLING,
  );
  deps.log(`listed: ${entries.length} ${JSON.stringify(plan.planned)}`);
  const shared = {
    in_list: sharedInList(entries),
    with_other_rows: await deps.heldElsewhere(
      [...plan.writes.values()].map((write) => write.url),
      entries.map((e) => e.companyNumber),
    ),
  };
  deps.log(`shared: ${JSON.stringify(shared)}`);
  if (args.report) {
    await deps.writeReport(args.report, JSON.stringify(plan.results, null, 1));
  }
  if (!args.apply) return 0;
  if (args.backup === undefined) {
    deps.error('--apply needs --backup, a file that does not exist yet');
    return 1;
  }

  const { applied, backedUp, failure } = await applyReviewed(plan, {
    backup: deps.backupTo(args.backup),
    write: args.confirm ? deps.confirm : deps.write,
  });
  deps.log(
    backedUp > 0 ? `backed up: ${backedUp} rows` : 'no backup was taken',
  );
  deps.log(`applied: ${JSON.stringify(applied)}`);
  if (failure) {
    deps.error(failure);
    return 1;
  }
  return 0;
}
