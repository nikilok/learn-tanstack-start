/**
 * Revalidation sweep orchestrator. Pure but for the dependencies injected into
 * it, mirroring lib/phase5/sweep.ts, so the control flow is testable without a
 * network or a database.
 *
 * One bounded slice per run, ordered by `checked_at ASC NULLS FIRST`: a row
 * never checked sorts first, and every processed row is stamped, so the cursor
 * rotates through the table without needing to remember where it got to. The
 * one row left unstamped is one a first failed read left as it was: the
 * selection takes such rows first, so its second read is the next run's, and
 * the run reads them last, once the rest of the slice has shown its egress works.
 */

import { hostNamer } from './company-naming.ts';
import type { WebsiteEvidence, WebsiteStatus } from './decide.ts';
import { CHOSEN_EVIDENCE, evidenceRank } from './decide.ts';
import {
  needsRender,
  pageKey,
  readHomepage,
  readWalkPage,
  walkTargets,
} from './disclosure-walk.ts';
import { visibleText } from './extract.ts';
import { DISCLOSURE_PATHS, RENDER_VISIT_MS } from './fetch-policy.ts';
import {
  judgeSite,
  type NameAndPlaceRow,
  type PageRead,
} from './name-and-place.ts';
import { siteAt } from './normalise-url.ts';
import type { Officer, OfficerLookup } from './officer-names.ts';
import {
  isAggregatorHost,
  looksChallenged,
  looksParked,
  looksPlaceholder,
  pageTooThin,
} from './page-signals.ts';
import type {
  NameAndPlaceCheck,
  RevalidateFailure,
  RevalidateResult,
} from './revalidate.ts';
import {
  awaitsSecondRead,
  proofPageToAsk,
  revalidate,
  TAKEN_OFF,
} from './revalidate.ts';

/** Hostname of a URL, or '' when it will not parse. */
function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
}

export type SweepRow = {
  companyNumber: string;
  url: string;
  status: WebsiteStatus;
  evidence: WebsiteEvidence;
  failureCount: number;
  /** Registered office postcode, for the weaker corroboration when the number
   *  is absent. Null when we hold no address for the company. */
  postcode: string | null;
  /** Whether this row has been through a sweep before. Disclosure probing runs
   *  on the first pass only — see findDisclosure. A site chosen with no proof
   *  stands on it through a challenge (standsOnEarlierProof). */
  everChecked: boolean;
  /** Stored proof page and confidence, carried so the writer can reconcile
   *  against them and lock on them rather than reasoning in SQL. */
  evidenceUrl: string | null;
  confidence: string | null;
  /** Companies House name; with the register's names, towns and the
   *  registered locality, what a `name_and_place` re-check reads. */
  companyName: string;
  sponsorNames: string[];
  registerTowns: string[];
  locality: string | null;
  /** The owner chose the row's address by hand. */
  pinned: boolean;
  /** Days since a pass last read the site and found the row verified, as of this pass's read of the row; null when none has, or a later read left it unverified. */
  verifiedDaysAgo: number | null;
};

export type FetchedPage =
  | { ok: true; url: string; html: string; attemptedUrl: string }
  | {
      ok: false;
      reason: RevalidateFailure;
      attemptedUrl: string;
      /** HTTP status when the host answered — 403 means live-but-refused, 404
       *  means the page is genuinely gone. */
      status?: number;
      /** The reply was a bot challenge or a security service's block, not the page. */
      challenged?: boolean;
      /** The robots.txt that closed the page is the site's own, not that of a site it forwards to. */
      ownBan?: boolean;
    };

export type SweepDeps = {
  selectRows(maxRows: number): Promise<SweepRow[]>;
  /** Fetch a site, trying host and scheme variants. */
  fetchSite(url: string): Promise<FetchedPage>;
  /** Fetch one exact URL, no variants — used for disclosure paths. */
  fetchPage(url: string): Promise<FetchedPage>;
  hasCompanyNumber(html: string, companyNumber: string): boolean;
  hasPostcode(html: string, postcode: string): boolean;
  /** The company's officers, resigned ones included, or why they could not be read. Absent, the officer arm is never re-read. */
  officers?(companyNumber: string): Promise<OfficerLookup>;
  /** Read one exact URL in a browser. Absent, a homepage whose proof is re-read and that shows a plain fetch nothing is not read. */
  renderPage?(url: string): Promise<FetchedPage>;
  /** Requests so far that were not sent because their address had stopped answering. Absent, none are held. */
  heldRequests?(): number;
  applyResult(row: SweepRow, result: RevalidateResult): Promise<boolean>;
  sleep(ms: number): Promise<void>;
  log(message: string): void;
};

export type SweepConfig = {
  maxRows: number;
  delayMs: number;
  /** How many legal/contact pages to try when the homepage carries no number.
   *  Bounded because this multiplies the request count for every row, and the
   *  disclosure is on the homepage or one click from it or effectively absent. */
  maxDisclosurePaths: number;
  dryRun: boolean;
  /** Print `company_number -> url -> verdict` for each row.
   *
   *  OFF unless a human explicitly passes --verbose. That per-row line IS the
   *  enriched dataset this crawl exists to produce, this repo is public, and
   *  Actions logs are world-readable — so printing it in CI hands the whole
   *  table over for free.
   *
   *  Deliberately an explicit opt-in rather than something inferred from
   *  `process.env.CI`: an env-sniffing guard fails OPEN if the variable is ever
   *  missing, which is the wrong direction for a control protecting data. */
  logRows: boolean;
  /** An operator's pass: put back a row an earlier pass took off when its site answers with a challenge and its proof still stands. Off unless asked for. */
  relistChallenged?: boolean;
};

/** Rows between progress heartbeats. Aggregate counts only — never an
 *  identifier — so a public log shows liveness without leaking data. */
const HEARTBEAT_ROWS = 50;

export type SweepSummary = {
  selected: number;
  live: number;
  dead: number;
  promoted: number;
  adoptedVariant: number;
  robotsBlocked: number;
  disclosureFetches: number;
  /** Rows whose page carried the company's registered office postcode, which
   *  is what confirms a registry row. Named `corroborated` because that is the
   *  column name in the workflow summary and changing it would break the
   *  `extract` greps in sweep-websites.yaml. */
  corroborated: number;
  /** Rows whose evidence tier went DOWN this pass. Counted separately from
   *  `promoted`, which used to be safe as an any-change counter only because
   *  revalidate could never lower a tier. A mass withdrawal reported as a
   *  large "promoted" figure is a silent unpublish wearing the job's
   *  healthiest-looking metric. */
  demoted: number;
  /** Rows held back from rendering: parked, for sale or a directory, as fetched or as a browser showed the homepage, or an `assessed` or `reviewed` row on a holding page or another host. */
  noSiteThere: number;
  /** `name_and_place` rows whose name or place was gone from every page read, and those not read well enough to tell. */
  nameAndPlaceGone: number;
  nameAndPlaceUnread: number;
  /** `name_and_place` homepages read again in a browser. */
  nameAndPlaceRendered: number;
  /** `registry_confirmed` rows with no postcode on the homepage whose confirmation was gone from every page read, those not read well enough to tell, and their homepages read again in a browser. */
  confirmationGone: number;
  confirmationUnread: number;
  confirmationRendered: number;
  updated: number;
  lockMissed: number;
  /** Rows left exactly as they were, a request of theirs held: nothing judged, nothing written. */
  leftUnread: number;
  /** Owner-pinned rows kept live on their proof page, their homepage declined to our crawler. */
  keptOnProofPage: number;
  /** Rows whose site answered with a bot challenge, whatever became of them. */
  challenged: number;
  /** Of those, listed rows left as they were on a proof that still stands, and rows an operator's pass put back. */
  keptOnEarlierProof: number;
  relisted: number;
  /** Rows the owner pinned and that were verified, left listed while robots.txt keeps our reader out. */
  keptOnOwnersWord: number;
  /** Rows a first failed read left as they were, for the next pass to read first. */
  leftAfterOneFailure: number;
  /** Rows an earlier pass left that way, read again: those that answered, those that failed again and came off, and those whose host gave no answer before any homepage had answered in the pass, left waiting and unwritten. */
  secondReadLive: number;
  secondReadFailed: number;
  secondReadHeld: number;
  /** Failed reads by kind (failureKind), whatever became of their rows. */
  failedBy: Record<string, number>;
  errored: number;
  /** Set when the run stopped early because nothing was reachable. */
  systemicAbort: boolean;
};

/** A failed read's kind: the fetcher's reason, and for an HTTP error its status. */
function failureKind(failed: { reason: string; status?: number }): string {
  return failed.reason === 'http_error' && failed.status !== undefined
    ? `http_${failed.status}`
    : failed.reason;
}

/** A run's failed reads as one line of counts, most frequent kind first. */
export function describeFailures(failedBy: Record<string, number>): string {
  const kinds = Object.entries(failedBy).sort(
    ([a, m], [b, n]) => n - m || a.localeCompare(b),
  );
  return kinds.length === 0
    ? 'none'
    : kinds.map(([kind, count]) => `${kind} ${count}`).join(', ');
}

/**
 * Consecutive unreachable rows, with no success at all, before the run stops.
 *
 * A runner with broken DNS or blocked egress fails every fetch, and each failed
 * row is committed as it goes — so a check at the END of the run diagnoses the
 * problem correctly while the demotions are already written, taking the links
 * off up to 900 company pages and sorting those rows to the back of the cursor
 * so they are the last to be revisited. 900 companies do not go offline on the
 * same night; this many in a row is our network, not theirs.
 */
export const SYSTEMIC_FAILURE_STREAK = 15;

/**
 * Look for the company's own number on the site: the homepage first, then a
 * bounded number of the pages a disclosure conventionally lives on.
 *
 * Probing is a FIRST-PASS activity only, for two reasons. A row already at
 * `crn_on_page` has the proof and only needs liveness thereafter. And a row
 * whose legal pages did not carry the number last time will almost certainly
 * not carry it next time either — without this gate, measured at ~1.6 extra
 * fetches per row, every subsequent pass would keep paying that cost forever
 * to re-learn the same negative.
 *
 * The cost is that a disclosure added to a site later goes unnoticed. That is
 * an acceptable trade: it would only move a row from `registry` to
 * `crn_on_page`, and both already render.
 */
async function findDisclosure(
  row: SweepRow,
  homepage: { url: string; html: string },
  config: SweepConfig,
  deps: SweepDeps,
  summary: SweepSummary,
): Promise<{ crnFoundAt: string | null; postcodeFoundAt: string | null }> {
  if (deps.hasCompanyNumber(homepage.html, row.companyNumber)) {
    return { crnFoundAt: homepage.url, postcodeFoundAt: null };
  }

  let postcodeFoundAt: string | null =
    row.postcode && deps.hasPostcode(homepage.html, row.postcode)
      ? homepage.url
      : null;

  if (!row.everChecked && row.evidence !== 'crn_on_page') {
    // Probe relative to the stored URL's own directory, not the bare origin.
    // normaliseWebsiteUrl keeps a path precisely because it identifies the
    // business — 665 rows look like `caremark.co.uk/arun`, one franchise of
    // many — so probing the origin spends the whole disclosure budget on the
    // franchisor's pages, which carry the franchisor's registration details.
    // Probe relative to the URL that ANSWERED, keeping the stored path. Using
    // row.url outright sent every probe for a variant-adopted row back to the
    // host that had just failed — guaranteed misses, and because probing is
    // first-pass-only those rows could never be promoted again. Using the
    // answering URL outright would instead drop the franchise path that 665
    // rows depend on, so it is the answering ORIGIN plus the stored directory.
    const answered = new URL(homepage.url);
    const dir = new URL(row.url).pathname.replace(/\/+$/, '');
    const base = answered;
    for (const path of DISCLOSURE_PATHS.slice(0, config.maxDisclosurePaths)) {
      await deps.sleep(config.delayMs);
      summary.disclosureFetches++;
      const page = await deps.fetchPage(`${base.origin}${dir}${path}`);
      if (!page.ok) continue;
      if (deps.hasCompanyNumber(page.html, row.companyNumber)) {
        return { crnFoundAt: page.url, postcodeFoundAt };
      }
      if (
        !postcodeFoundAt &&
        row.postcode &&
        deps.hasPostcode(page.html, row.postcode)
      ) {
        postcodeFoundAt = page.url;
      }
    }
  }

  return { crnFoundAt: null, postcodeFoundAt };
}

/** Hosts a re-check treats as directories beyond the listed ones: none, as the sweep's own checks do. */
const NO_CROWDED: ReadonlySet<string> = new Set();

/** A failed fetch that says a page is not there to read, rather than that it would not answer. */
function notThere(
  page: Extract<FetchedPage, { ok: false }>,
  proofPage: boolean,
): boolean {
  if (page.reason === 'http_error') {
    return page.status === 404 || page.status === 410;
  }
  // A file, or a path robots.txt closes, was never read for the proof: unless it was the proof page.
  return (
    !proofPage &&
    (page.reason === 'not_html' || page.reason === 'blocked_by_robots')
  );
}

/** Which proof a re-check reads: a `name_and_place` row's rule, or what confirms a registry row beyond its homepage postcode. */
type ProofKind = 'name_and_place' | 'confirmation';

/** What a browser's read of a homepage landed on in place of the site. */
type Landing = 'directory' | 'parked';

/** What a re-check read: whether the proof holds and on which page, the page stating the company's own number when one it read does, and what the browser landed on when that was no site. */
type Recheck = {
  check: NameAndPlaceCheck;
  proofAt: string | null;
  numberAt: string | null;
  landedOn: Landing | null;
};

/** The proof read again on a page, or held by the rule with none to name. */
function proofHolds(proofAt: string | null): Recheck {
  return { check: 'holds', proofAt, numberAt: null, landedOn: null };
}

/** The company's own number on a page read: it outranks the proof being re-read. */
function numberStated(at: string): Recheck {
  return { check: 'holds', proofAt: at, numberAt: at, landedOn: null };
}

/** The browser landed on no site: the proof is unread, and nothing on that page is. */
function noSiteShown(landedOn: Landing): Recheck {
  return { check: 'unknown', proofAt: null, numberAt: null, landedOn };
}

/** What a browser's read of a homepage landed on when that is no site: a listed directory, as the sweep judges a fetch's host, or a parked page. */
function landingOf(servedUrl: string, parked: boolean): Landing | null {
  if (isAggregatorHost(hostOf(servedUrl))) return 'directory';
  return parked ? 'parked' : null;
}

/** Origin of a URL, or null when it will not parse. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Re-read a row's proof: the homepage, its proof page, then the walk's pages
 * until the rule holds again. A homepage that shows a plain fetch nothing is
 * read in a browser, as discovery read it, and so is the walk. Officers are
 * asked for only once the proof page has been tried. `gone` only when every
 * page it tried was read or is not there; resigned officers count, as
 * turnover is not the site changing. A confirmation also holds on the
 * registered postcode on a page naming the company in full, reads the rule on the
 * host that served the homepage, as the re-walk that found it did, and walks
 * that host's fixed paths ahead of the stored host's. The company's number on
 * any page read ends the re-check. So does a browser landing on a directory
 * or a parked page: nothing there is read, and the sweep holds the row.
 */
async function recheckProof(
  kind: ProofKind,
  row: SweepRow,
  homepage: { url: string; servedUrl: string; html: string },
  config: SweepConfig,
  deps: SweepDeps,
  summary: SweepSummary,
): Promise<Recheck> {
  const confirms = kind === 'confirmation';
  const company: NameAndPlaceRow = {
    companyNumber: row.companyNumber,
    companyName: row.companyName,
    sponsorNames: row.sponsorNames,
    postcode: row.postcode,
    registerTowns: row.registerTowns,
    locality: row.locality,
  };
  let home = readHomepage(
    company,
    homepage.url,
    homepage.servedUrl,
    homepage.html,
    NO_CROWDED,
  );
  let homeText = visibleText(homepage.html);
  let servedHome = homepage.servedUrl;
  let fetchPage = deps.fetchPage;
  let deadline: number | null = null;
  const tried = new Set([pageKey(homepage.url), pageKey(homepage.servedUrl)]);
  if (deps.renderPage && needsRender(home)) {
    if (confirms) summary.confirmationRendered++;
    else summary.nameAndPlaceRendered++;
    const started = Date.now();
    const shown = await deps.renderPage(homepage.url);
    if (shown.ok) {
      const seen = readHomepage(
        company,
        homepage.url,
        shown.url,
        shown.html,
        NO_CROWDED,
      );
      // A directory or a parked page is no site: the sweep holds the row, with nothing on that page read.
      const landedOn = landingOf(shown.url, seen.parked);
      if (landedOn) return noSiteShown(landedOn);
      // A platform's page reads nothing either, and holds nothing.
      if (!seen.onAggregator) {
        home = seen;
        homeText = visibleText(shown.html);
        servedHome = shown.url;
        fetchPage = deps.renderPage;
        tried.add(pageKey(shown.url));
        deadline = started + RENDER_VISIT_MS;
      }
    }
  }
  // Attributed to the URL the row stores, as the sweep's own number check is.
  if (home.crnFound) return numberStated(homepage.url);
  if (confirms && home.namedInFullAt) return proofHolds(home.namedInFullAt);
  const pages: PageRead[] = [...(home.pages ?? [])];
  const site = { url: confirms ? servedHome : row.url, pages };
  // A cookie wall, a script shell, a menu its scripts build or a bot challenge shows nothing either way.
  let unread =
    pageTooThin(homeText) || looksChallenged(homeText) || home.siteLinks === 0;
  const proofPage = row.evidenceUrl;
  let mayAsk = !proofPage || tried.has(pageKey(proofPage));
  let officers: Officer[] | null | undefined;
  const judge = async () => {
    let verdict = judgeSite(company, site, officers ?? undefined);
    if (verdict.kind === 'needs_officers' && officers === undefined && mayAsk) {
      const answer = await deps.officers?.(row.companyNumber);
      officers = Array.isArray(answer) ? answer : null;
      verdict = judgeSite(company, site, officers ?? undefined);
    }
    return verdict;
  };
  let verdict = await judge();
  if (verdict.kind === 'proved') return proofHolds(verdict.evidenceUrl);

  const dir = new URL(row.url).pathname.replace(/\/+$/, '');
  const storedOrigin = new URL(homepage.url).origin;
  // A confirmation is read where the site is served, then on the stored host: one that forwards its homepage may answer none of its own paths, or map them elsewhere.
  const servedOrigin = confirms ? originOf(servedHome) : null;
  const origins =
    servedOrigin && servedOrigin !== storedOrigin
      ? [servedOrigin, storedOrigin]
      : [storedOrigin];
  const targets = [
    ...(proofPage ? [proofPage] : []),
    ...origins.flatMap((origin) =>
      walkTargets(
        `${origin}${dir}`,
        home.legalLinks ?? [],
        DISCLOSURE_PATHS.length,
        home.aboutLinks ?? [],
      ),
    ),
  ];
  for (const target of targets) {
    if (tried.has(pageKey(target))) continue;
    // A site too slow for its visit in the browser is unread, never gone.
    if (deadline !== null && Date.now() >= deadline) {
      unread = true;
      break;
    }
    tried.add(pageKey(target));
    await deps.sleep(config.delayMs);
    summary.disclosureFetches++;
    const page = await fetchPage(target);
    if (target === proofPage) mayAsk = true;
    if (!page.ok) {
      if (!notThere(page, target === proofPage)) unread = true;
      continue;
    }
    const text = visibleText(page.html);
    if (looksChallenged(text) || (target === proofPage && pageTooThin(text))) {
      unread = true;
    }
    const read = readWalkPage(company, page.url, page.html, NO_CROWDED);
    if (!read) continue;
    if (read.crnFound) return numberStated(page.url);
    if (confirms && read.namedInFull) return proofHolds(page.url);
    pages.push(read.read);
    verdict = await judge();
    if (verdict.kind === 'proved') return proofHolds(verdict.evidenceUrl);
  }
  // Every page read: the officers decide it now if anything does.
  mayAsk = true;
  verdict = await judge();
  if (verdict.kind === 'proved') return proofHolds(verdict.evidenceUrl);
  // Still asking for officers: they could not be read, so neither could the proof.
  if (verdict.kind === 'needs_officers') unread = true;
  return {
    check: unread ? 'unknown' : 'gone',
    proofAt: null,
    numberAt: null,
    landedOn: null,
  };
}

/** The proof the sweep re-reads for a row, if any: a `name_and_place` row's rule, or a confirmed registry row's proof when its homepage shows no postcode. */
function proofToRecheck(
  evidence: WebsiteEvidence,
  postcodeConfirms: boolean,
): ProofKind | null {
  if (evidence === 'name_and_place') return 'name_and_place';
  // The homepage postcode confirms it by itself; only without one is the rest re-read.
  return evidence === 'registry_confirmed' && !postcodeConfirms
    ? 'confirmation'
    : null;
}

/** Count what a re-check found: a landing on no site as a row held back, else a proof gone or unread under its kind. */
function countRecheck(
  summary: SweepSummary,
  kind: ProofKind,
  recheck: Recheck,
): void {
  if (recheck.landedOn) {
    summary.noSiteThere++;
    return;
  }
  const confirms = kind === 'confirmation';
  if (recheck.check === 'gone') {
    if (confirms) summary.confirmationGone++;
    else summary.nameAndPlaceGone++;
  }
  if (recheck.check === 'unknown') {
    if (confirms) summary.confirmationUnread++;
    else summary.nameAndPlaceUnread++;
  }
}

/**
 * Remove a row's identifiers from free text.
 *
 * Errors quote what failed, so a message can carry the address even when the
 * caller never interpolated it. The host is stripped separately from the full
 * URL because DNS errors name only the host.
 */
function redactRowIdentity(text: string, row: SweepRow): string {
  let out = text.split(row.companyNumber).join('<company>');
  out = out.split(row.url).join('<url>');
  try {
    out = out.split(new URL(row.url).hostname).join('<host>');
  } catch {
    // Unparseable stored URL; the whole-string replace above already covered it.
  }
  return out;
}

/**
 * Whether an owner's site, its homepage declined to our crawler, still serves
 * the row's proof page: read under every guard a fetch passes, on the row's
 * own site, and showing no challenge. False when the row has no such page to
 * ask (proofPageToAsk).
 */
async function answersOnProofPage(
  row: SweepRow,
  failure: Extract<FetchedPage, { ok: false }>,
  config: SweepConfig,
  deps: SweepDeps,
): Promise<boolean> {
  const proofPage = proofPageToAsk(row, failure);
  if (proofPage === null) return false;
  await deps.sleep(config.delayMs);
  const page = await deps.fetchPage(proofPage);
  if (!page.ok) return false;
  // Where it landed decides: a forward to another site, or to a directory, is not this site answering.
  if (siteAt(page.url) !== siteAt(row.url)) return false;
  if (isAggregatorHost(hostOf(page.url))) return false;
  return !looksChallenged(visibleText(page.html));
}

/** Run one bounded slice of the revalidation sweep. */
export async function sweepWebsites(
  config: SweepConfig,
  deps: SweepDeps,
): Promise<SweepSummary> {
  const summary: SweepSummary = {
    selected: 0,
    live: 0,
    dead: 0,
    promoted: 0,
    adoptedVariant: 0,
    robotsBlocked: 0,
    disclosureFetches: 0,
    corroborated: 0,
    demoted: 0,
    noSiteThere: 0,
    nameAndPlaceGone: 0,
    nameAndPlaceUnread: 0,
    nameAndPlaceRendered: 0,
    confirmationGone: 0,
    confirmationUnread: 0,
    confirmationRendered: 0,
    updated: 0,
    lockMissed: 0,
    leftUnread: 0,
    keptOnProofPage: 0,
    challenged: 0,
    keptOnEarlierProof: 0,
    relisted: 0,
    keptOnOwnersWord: 0,
    leftAfterOneFailure: 0,
    secondReadLive: 0,
    secondReadFailed: 0,
    secondReadHeld: 0,
    failedBy: {},
    errored: 0,
    systemicAbort: false,
  };
  let failureStreak = 0;
  // Homepages that answered, whatever became of their rows: what the stop for broken egress reads.
  let homepagesAnswered = 0;

  const selected = await deps.selectRows(config.maxRows);
  summary.selected = selected.length;
  // Second reads go last. At the head, a run of them failing reads as broken
  // egress and stops a pass that could reach every row behind them. By the
  // time a pass reaches them, its other rows have shown whether it can read.
  const rows = [
    ...selected.filter((row) => !awaitsSecondRead(row)),
    ...selected.filter((row) => awaitsSecondRead(row)),
  ];

  for (const [index, row] of rows.entries()) {
    if (index > 0) await deps.sleep(config.delayMs);
    const heldBefore = deps.heldRequests?.() ?? 0;
    try {
      const fetched = await deps.fetchSite(row.url);
      // An answered homepage shows our egress works, whatever later steps do to the row.
      if (fetched.ok) {
        homepagesAnswered++;
        failureStreak = 0;
      }
      const proofPageAnswered =
        !fetched.ok && (await answersOnProofPage(row, fetched, config, deps));
      if (proofPageAnswered) summary.keptOnProofPage++;

      let crnFoundAt: string | null = null;
      let postcodeFoundAt: string | null = null;
      let postcodeConfirms = false;
      let onAggregator = false;
      let looksParkedPage = false;
      let placeholder = false;
      let servedElsewhere = false;
      let thinPage = false;
      let nameAndPlace: NameAndPlaceCheck | undefined;
      let nameAndPlaceAt: string | null = null;
      let confirmation: NameAndPlaceCheck | undefined;
      let confirmationAt: string | null = null;
      if (fetched.ok) {
        // Read off the homepage we already have — no extra request.
        //
        // The host is the POST-redirect one, because a stored URL that 301s
        // into a directory has to be judged on where it actually lands:
        // pairing the final page's content with the pre-redirect host let such
        // a row escape isAggregatorHost entirely.
        //
        // The postcode is checked on the HOMEPAGE specifically, not taken from
        // findDisclosure below, because this signal revokes as well as
        // confirms and so must be recomputed identically on every pass.
        // Disclosure-path probing is first-pass-only, so keying off it would
        // read as absent from the second pass on and revoke every row it had
        // just confirmed.
        const text = visibleText(fetched.html);
        const host = hostOf(fetched.url);
        onAggregator = isAggregatorHost(host);
        looksParkedPage = looksParked(text);
        const chosen = CHOSEN_EVIDENCE.has(row.evidence);
        placeholder = chosen && looksPlaceholder(text);
        servedElsewhere = chosen && !hostNamer(row)(host);
        thinPage = pageTooThin(text);
        postcodeConfirms = Boolean(
          row.postcode && deps.hasPostcode(fetched.html, row.postcode),
        );
        if (postcodeConfirms) summary.corroborated++;
        if (onAggregator || looksParkedPage || placeholder || servedElsewhere) {
          summary.noSiteThere++;
        }

        // Attribute proof to the URL this row will STORE (the variant we
        // tried), not to fetched.url which is post-redirect. Otherwise a site
        // that 301s to an acquirer records evidence_url on the acquirer's
        // domain while url stays the original — a proof page that does not
        // belong to the URL it claims to prove.
        const found = await findDisclosure(
          row,
          { url: fetched.attemptedUrl, html: fetched.html },
          config,
          deps,
          summary,
        );
        crnFoundAt = found.crnFoundAt;
        postcodeFoundAt = found.postcodeFoundAt;

        // A number promotes it and a directory or holding page holds it anyway.
        const kind =
          crnFoundAt || onAggregator || looksParkedPage
            ? null
            : proofToRecheck(row.evidence, postcodeConfirms);
        if (kind) {
          const recheck = await recheckProof(
            kind,
            row,
            {
              url: fetched.attemptedUrl,
              servedUrl: fetched.url,
              html: fetched.html,
            },
            config,
            deps,
            summary,
          );
          crnFoundAt = recheck.numberAt;
          // Where the browser landed is the homepage's shape, as where the fetch landed is.
          if (recheck.landedOn === 'directory') onAggregator = true;
          if (recheck.landedOn === 'parked') looksParkedPage = true;
          if (kind === 'confirmation') {
            confirmation = recheck.check;
            confirmationAt = recheck.proofAt;
          } else {
            nameAndPlace = recheck.check;
            nameAndPlaceAt = recheck.proofAt;
          }
          countRecheck(summary, kind, recheck);
        }
      }

      // Not fully read, so not judged: the row is left as it was for the next pass.
      if ((deps.heldRequests?.() ?? 0) > heldBefore) {
        summary.leftUnread++;
        continue;
      }

      const result = revalidate({
        storedUrl: row.url,
        evidence: row.evidence,
        status: row.status,
        failureCount: row.failureCount,
        attemptedUrl: fetched.attemptedUrl,
        outcome: fetched.ok
          ? { ok: true }
          : {
              ok: false,
              reason: fetched.reason,
              status: fetched.status,
              challenged: fetched.challenged,
              ownBan: fetched.ownBan,
            },
        crnFoundAt,
        postcodeFoundAt,
        postcodeConfirms,
        onAggregator,
        looksParked: looksParkedPage,
        placeholder,
        servedElsewhere,
        pageTooThin: thinPage,
        nameAndPlace,
        nameAndPlaceAt,
        confirmation,
        confirmationAt,
        pinned: row.pinned,
        proofPage: row.evidenceUrl,
        proofPageAnswered,
        verifiedDaysAgo: row.verifiedDaysAgo,
        everChecked: row.everChecked,
        relistChallenged: config.relistChallenged,
      });
      if (!fetched.ok && fetched.challenged) summary.challenged++;
      if (result.earlierProof === 'kept') summary.keptOnEarlierProof++;
      if (result.earlierProof === 'relisted') summary.relisted++;
      if (result.keptOnOwnersWord) summary.keptOnOwnersWord++;
      if (!fetched.ok) {
        const kind = failureKind(fetched);
        summary.failedBy[kind] = (summary.failedBy[kind] ?? 0) + 1;
      }
      if (!result.checkedAt) summary.leftAfterOneFailure++;
      // A row an earlier pass left after one failed read: this is its second.
      const secondRead = awaitsSecondRead(row);
      const failedAgain = secondRead && TAKEN_OFF.includes(result.status);
      // A pass no homepage has answered cannot tell a site that gave no answer
      // from its own egress failing, so it confirms no such failure: the row
      // is left waiting, unwritten, for a pass that can. A host that answered
      // and refused has answered: that failure is the site's, and is written.
      const held =
        failedAgain && !result.hostAnswered && homepagesAnswered === 0;
      if (secondRead && result.live) summary.secondReadLive++;
      if (failedAgain && !held) summary.secondReadFailed++;
      if (held) summary.secondReadHeld++;

      if (result.live) {
        summary.live++;
        // A row kept on its proof page: its host answered, so this is not our egress.
        failureStreak = 0;
      } else if (result.hostAnswered) {
        // A host that refused us is still a host that answered, so it says
        // nothing about our egress. Counting these tripped the breaker on the
        // 665 same-origin franchise rows, which sit adjacent in the cursor:
        // one origin blocking us aborted the whole nightly slice and red-failed
        // the job with a diagnosis pointing at our network.
        failureStreak = 0;
      } else if (!secondRead) {
        // A second read is of a site that failed once already: a run of them
        // failing says nothing new about our egress. Counted, the oldest of a
        // slice of second reads could stop every pass before it wrote a row.
        failureStreak++;
      }
      if (result.status === 'dead' && !held) summary.dead++;
      if (!fetched.ok && fetched.reason === 'blocked_by_robots') {
        summary.robotsBlocked++;
      }
      if (result.evidence !== row.evidence) {
        // Direction matters now that a tier can be withdrawn. Lumping both
        // into `promoted` reported a mass unpublish as the run's best number.
        // Strictly, in both directions. registry_unconfirmed and
        // llm_adjudicated share a rung, so a lateral swap between them is
        // neither a promotion nor a withdrawal and must not inflate either.
        const before = evidenceRank(row.evidence);
        const after = evidenceRank(result.evidence);
        if (after > before) summary.promoted++;
        else if (after < before) summary.demoted++;
      }
      if (result.url !== row.url) summary.adoptedVariant++;

      // Checked BEFORE the dry-run short-circuit, so --dry-run previews the
      // same behaviour a real run would have — including stopping early. Behind
      // the `continue` it never fired at all, and a dry run against a broken
      // runner burned the whole slice's fetches proving nothing.
      // The nothing-has-answered half is load-bearing and was wrong to drop. Rows are
      // swept in checked_at order and CQC's file is alphabetical by provider,
      // so a defunct group can put 15 genuinely dead domains next to each
      // other — aborting there skips the rest of a slice that is working fine
      // and red-fails the job nightly. Requiring that NOTHING has succeeded
      // costs nothing against real broken egress, where nothing does.
      const abort =
        homepagesAnswered === 0 && failureStreak >= SYSTEMIC_FAILURE_STREAK;
      if (abort) {
        summary.systemicAbort = true;
        deps.log(
          `  ABORTING: ${failureStreak} consecutive rows unreachable and nothing has succeeded — this is our egress, not their sites.`,
        );
      }

      if (config.logRows) {
        deps.log(
          `  ${config.dryRun ? '[dry] ' : ''}${row.companyNumber} ${row.url} — ${result.note}${held ? '; not written: no homepage has answered in this pass' : ''}`,
        );
      }

      if ((index + 1) % HEARTBEAT_ROWS === 0) {
        deps.log(
          `  … ${index + 1}/${rows.length} rows, ${summary.live} live, ${summary.dead} dead`,
        );
      }

      if (config.dryRun || held) {
        if (abort) break;
        continue;
      }
      const applied = await deps.applyResult(row, result);
      if (applied) summary.updated++;
      else summary.lockMissed++;
      // Stop BEFORE committing another 800 demotions, not after.
      if (abort) break;
    } catch (err) {
      // Whatever else went wrong, a row with a request held back was left unread, not failed.
      if ((deps.heldRequests?.() ?? 0) > heldBefore) summary.leftUnread++;
      else summary.errored++;
      const raw = err instanceof Error ? err.message : String(err);
      // The error path needs the same gate as the success path — it was
      // unconditional, so one thrown fetch published a company/URL pair however
      // logRows was set. Redaction rather than a bare prefix swap because the
      // MESSAGE carries the address too: DNS failures quote the host, URL
      // parse errors quote the input.
      deps.log(
        config.logRows
          ? `  ERROR ${row.companyNumber} ${row.url}: ${raw}`
          : `  ERROR row ${index + 1}: ${redactRowIdentity(raw, row)}`,
      );
    }
  }

  return summary;
}
