/**
 * Write the listed reviewed sites to their rows as `reviewed`, each row backed
 * up as stored first. Written rows wait for the sweep before they render, and
 * the tier renders only while its arm is switched on (publishable.ts); a row
 * the sweep proves by a number or postcode leaves the tier and renders on
 * that proof. Prints counts only.
 *
 * With `--confirm` the list instead confirms the sites its rows already hold:
 * each is marked on its row (reviewed_url), its link set where one is given,
 * and nothing else of the row is written. A confirmed row renders only while
 * its own arm is switched on.
 *
 * Run from monorepo root:
 *   bun apps/web/scripts/apply-reviewed-websites.ts --list=reviewed.json --dry-run
 *   bun apps/web/scripts/apply-reviewed-websites.ts --list=reviewed.json --backup=backup.json --apply
 *   bun apps/web/scripts/apply-reviewed-websites.ts --confirm --list=held.json --dry-run
 *
 * The list: [{ "companyNumber", "url", "linkUrl"?, "fact" }]. Without
 * `--apply` the run only plans; `--report=file` writes each outcome to a new file.
 *
 * Env: POSTGRES_URL.
 */

import { writeFileSync } from 'node:fs';

import { neon } from '@ss/db/client';

import { dbFingerprint } from '../src/lib/phase5/db-host.ts';
import { makeCrowdedHosts } from '../src/lib/websites/discover-sql.ts';
import { makeBackup } from '../src/lib/websites/rejected-site-run.ts';
import {
  makeHeldElsewhere,
  makeReadReviewed,
  makeWriteConfirmed,
  makeWriteReviewed,
} from '../src/lib/websites/reviewed-sql.ts';
import type { ReviewedPage } from '../src/lib/websites/reviewed.ts';
import { runReviewed } from './lib/reviewed-apply.ts';
import { parseReviewedArgs, type ReviewedArgs } from './lib/reviewed-args.ts';
import { loadScriptEnv } from './lib/script-utils.ts';
import { fetchPage, fetchSite, type PageFetch } from './lib/web-fetch.ts';

loadScriptEnv(import.meta.url);

let args: ReviewedArgs;
try {
  args = parseReviewedArgs(process.argv.slice(2));
} catch (error) {
  console.error(`  ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

/** A fetch result as the checks read it. */
const asPage = (result: PageFetch): ReviewedPage =>
  result.ok ? { ok: true, url: result.url, html: result.html } : { ok: false };

const sql = neon(process.env.POSTGRES_URL as string);
console.log(
  `  db: ${dbFingerprint(process.env.POSTGRES_URL as string)}${args.apply ? '' : ' (DRY RUN)'}`,
);
process.exitCode = await runReviewed(args, {
  exists: (path) => Bun.file(path).exists(),
  readList: (path) => Bun.file(path).json(),
  read: makeReadReviewed(sql),
  crowdedHosts: makeCrowdedHosts(sql),
  fetchSite: async (url) => asPage(await fetchSite(url)),
  fetchPage: async (url) => asPage(await fetchPage(url)),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  heldElsewhere: makeHeldElsewhere(sql),
  backupTo: (path) => makeBackup(path, new Date()),
  write: makeWriteReviewed(sql),
  confirm: makeWriteConfirmed(sql),
  // A new file only, as the backup is.
  writeReport: async (path, text) => writeFileSync(path, text, { flag: 'wx' }),
  log: (message) => console.log(`  ${message}`),
  error: (message) => console.error(`  ${message}`),
});
