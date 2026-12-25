/**
 * Pure decision for one revalidation: given what is stored and what a fetch
 * found, what should the row become. No I/O.
 *
 * This is the one legitimate way a row moves DOWN the ladder. decideWebsite is
 * upgrade-only because a weaker discoverer must never overwrite a stronger
 * one's answer; liveness is different, because a URL that has stopped
 * resolving is not a weaker opinion about the same fact, it is the fact having
 * changed.
 *
 * Stamping `checked_at` is the point of the whole exercise: with it NULL a row
 * cannot render, however sound its identity evidence, because only 74% of
 * registry URLs actually resolve.
 */

import type { WebsiteEvidence, WebsiteStatus } from './decide.ts';
import {
  CHOSEN_EVIDENCE,
  evidenceConfidence,
  evidenceRank,
  statusForEvidence,
} from './decide.ts';
import { siteAt } from './normalise-url.ts';

/** Why a fetch did not produce a page. Mirrors web-fetch's FetchFailure. */
export type RevalidateFailure =
  | 'http_error'
  | 'tls'
  | 'dns_or_refused'
  | 'timeout'
  | 'blocked_by_robots'
  | 'private_address'
  | 'not_html'
  | 'too_large'
  // The sweep leaves such a row unjudged; one that reached here is a failed fetch.
  | 'address_paused';

export type RevalidateInput = {
  storedUrl: string;
  evidence: WebsiteEvidence;
  status: WebsiteStatus;
  failureCount: number;
  /** The variant that answered, before redirects. */
  attemptedUrl: string;
  outcome:
    | { ok: true }
    | {
        ok: false;
        reason: RevalidateFailure;
        status?: number;
        /** The reply was a bot challenge or a security service's block, not the page (looksChallenged, read by the fetcher). */
        challenged?: boolean;
        /** A robots ban that is the site's own, not that of a site it forwards to (read by the fetcher). */
        ownBan?: boolean;
      };
  /** Set when the company's registered number was found on a fetched page. */
  crnFoundAt?: string | null;
  /** Set when the registered office postcode was found on a fetched page. */
  postcodeFoundAt?: string | null;
  /**
   * Whether the company's registered office postcode appears on the HOMEPAGE.
   *
   * The one signal here that can move a row DOWN as well as up, so it must be
   * recomputed identically on every pass — which is why it is the homepage
   * rather than `postcodeFoundAt`, whose disclosure-path probing is
   * first-pass-only and would therefore read as absent from the second pass on
   * and revoke every row it had just confirmed.
   */
  postcodeConfirms?: boolean;
  /**
   * The final host is a known directory or profile site. A CERTAIN fact about
   * the host, not a guess about the page, which is why it is separate from
   * `looksParked` and why nothing is exempt from it. The host is the fetch's,
   * or the one a browser landed on when a re-check read the homepage there.
   */
  onAggregator?: boolean;
  /**
   * The page looks parked, for sale, or under construction. A HEURISTIC over
   * page text, so `manual` and `crn_on_page` are exempt: an ordinary one-page
   * site announcing "our new wing is coming soon" trips it. The page is the
   * fetch's, or the one a browser showed when a re-check read the homepage.
   */
  looksParked?: boolean;
  /**
   * The page carried too little text to have shown an address at all — a
   * cookie wall, a JS shell, or a response truncated at the fetcher's 2MB cap.
   *
   * Absence of the postcode on such a page is not evidence the site stopped
   * publishing it, so it must not withdraw a confirmation. Without this a
   * single interstitial unpublishes the link and the next clean pass restores
   * it, which reads to a visitor as a company website that flickers. A
   * `confirmation` read as gone still withdraws: that re-check read the site.
   */
  pageTooThin?: boolean;
  /** The page is a holding page (looksPlaceholder): read for `assessed` and `reviewed` rows, which it holds back. */
  placeholder?: boolean;
  /** The page was served from a host that names no company of the row's: read for `assessed` and `reviewed` rows, which it holds back. */
  servedElsewhere?: boolean;
  /** A `name_and_place` row's re-check: its name or officer and its place still read, gone from pages that read, or not known this pass. */
  nameAndPlace?: NameAndPlaceCheck;
  /** The page the re-check read the proof on, when it holds. */
  nameAndPlaceAt?: string | null;
  /** A `registry_confirmed` row's re-check when its homepage shows no postcode: what confirmed it still read on another page, gone from pages that read, or not known this pass. */
  confirmation?: NameAndPlaceCheck;
  /** The page that re-check read it on, when it holds. */
  confirmationAt?: string | null;
  /** The owner chose the row's address by hand. */
  pinned?: boolean;
  /** The page the row's proof was read on, as stored. */
  proofPage?: string | null;
  /** The row's proof page answered this pass, asked because the homepage would not serve our crawler (proofPageToAsk). */
  proofPageAnswered?: boolean;
  /** Days since a pass last read the site and found the row verified; null when none has, or a later read left it unverified. */
  verifiedDaysAgo?: number | null;
  /** A pass has checked the row at the address it holds, and none has taken it off since. */
  everChecked?: boolean;
  /** An operator's pass: a row an earlier pass took off is put back when its site answers with a challenge and its proof still stands. */
  relistChallenged?: boolean;
};

/** What re-reading a `name_and_place` row's proof found. */
export type NameAndPlaceCheck = 'holds' | 'gone' | 'unknown';

export type RevalidateResult = {
  url: string;
  status: WebsiteStatus;
  evidence: WebsiteEvidence;
  confidence: string;
  evidenceUrl: string | null;
  failureCount: number;
  /** Whether the pass stamps the row as checked. False only when a first failed read left it as it was: unstamped, it is the next pass's first read. */
  checkedAt: boolean;
  /** Set when this pass produced identity evidence worth timestamping. */
  verified: boolean;
  /** Whether the site answered. A failure verdict is the sweep's alone to make
   *  and is written unconditionally; a success-derived status is computed from
   *  evidence the importer may meanwhile have improved, so it is guarded. */
  live: boolean;
  /** Whether the HOST responded at all, even though we could not read the URL.
   *  Distinct from `live`: it does not affect the verdict, but it is how the
   *  circuit breaker tells a broken runner from sites that are refusing us. */
  hostAnswered: boolean;
  /** Set when the site answered with a challenge and nothing was read: the row was kept on its earlier proof, or put back on it by an operator's pass. */
  earlierProof?: 'kept' | 'relisted';
  /** Set when the site's robots.txt kept our reader out and the row was kept on the owner's word. */
  keptOnOwnersWord?: true;
  note: string;
};

/**
 * Consecutive failed passes before a row stops rendering.
 *
 * One failure is not evidence a site has gone — a timeout, a certificate
 * renewal or a host having a bad afternoon all look identical to a permanent
 * disappearance at the moment they happen, and so does a pass whose own
 * network is failing. Of 1,150 rows one failed read had taken off, 708
 * answered a second read. The first failure therefore leaves the row as it
 * was, unstamped, so the next pass reads it first.
 */
export const HIDE_AFTER_FAILURES = 2;

/** Consecutive failed passes before a row is called dead: the one after it came off, a whole rotation later. */
export const DEAD_AFTER_FAILURES = 3;

/** Statuses of a row a failed read has taken off. */
export const TAKEN_OFF: readonly WebsiteStatus[] = ['unreachable', 'dead'];

/** Whether a row waits on its second read: a failed read is counted against it, and no pass has taken it off. */
export function awaitsSecondRead(row: {
  status: WebsiteStatus;
  failureCount: number;
}): boolean {
  return row.failureCount > 0 && !TAKEN_OFF.includes(row.status);
}

/** Tiers the postcode check may move between, in either direction. Never
 *  `crn_on_page` or `manual`: the company's own registration number and an
 *  owner's decision both outrank an address match. */
const CONFIRMABLE = new Set<WebsiteEvidence>([
  'registry',
  'registry_confirmed',
]);

/** Tiers no page-shape heuristic may unpublish. `manual` is an owner decision
 *  and `crn_on_page` is the company's own registration number found on the
 *  site; a phrase match on a short page is not evidence against either. An
 *  ordinary one-page care home announcing "our new wing is coming soon" clears
 *  looksParked's bar, and without this it silently removed the link. */
export const TERMINAL_EVIDENCE: ReadonlySet<WebsiteEvidence> = new Set([
  'manual',
  'crn_on_page',
]);

/**
 * Failures where the host answered but the stored URL was never actually read.
 *
 * These get a NOTE, not an exemption. An earlier version treated them as proof
 * of life — resetting the failure count and returning the row to `verified` —
 * and that one branch produced two separate defects: a robots-banned URL nobody
 * had ever fetched satisfied the render gate, and a permanently-403 host could
 * never reach DEAD_AFTER_FAILURES, so a broken link was published forever.
 *
 * The exemption was wrong on the architecture's own terms. `verified` plus a
 * stamped `checked_at` means "we fetched this and it answered". A 403 to our
 * bot, a robots ban or a non-HTML body all mean we did not. We may well be
 * losing a link that works for a human, but publishing a URL we could not
 * verify is the exact failure this whole design exists to prevent — so an
 * unverifiable URL correctly stops rendering, and eventually is written off.
 * The distinction survives in the note and in the sweep's own counters, so an
 * operator can tell bot management from a dead domain.
 *
 * A first failed read keeps that meaning: it stamps nothing, so the row is as
 * the last pass to read it left it, and it stops rendering at the second
 * (HIDE_AFTER_FAILURES).
 *
 * One exception keeps that meaning: an address the owner pinned whose site
 * still serves our crawler the row's proof page (proofPageToAsk). A page of
 * the site was fetched and answered, and a pass that cannot read it fails as
 * any other does.
 *
 * A second one widens it on purpose: a reply that is itself a bot challenge
 * (standsOnEarlierProof). The site stands and a browser passes, so a row a
 * pass verified within PROOF_STANDS_DAYS keeps its standing, unstamped. A
 * bare 403 or a robots ban still fails: an emptied host sends the same.
 *
 * A third is the owner's alone: a robots ban leaves a site they pinned and
 * that was verified within PROOF_STANDS_DAYS listed (standsOnOwnersWord).
 */
const ANSWERED_BUT_UNREAD = new Set<RevalidateFailure>([
  'blocked_by_robots',
  'not_html',
  'too_large',
]);

/** Whether the host answered, for reporting only — never for the verdict. */
function hostAnswered(reason: RevalidateFailure, status?: number): boolean {
  return (
    ANSWERED_BUT_UNREAD.has(reason) || (reason === 'http_error' && !!status)
  );
}

/** Statuses by which a site that stands declines a crawler the page. */
const DECLINED_STATUSES: ReadonlySet<number> = new Set([403, 429]);

/** Whether a failed read is the site declining our crawler the page: a refusal, or a redirect that names nowhere to go. */
function declinedOurCrawler(
  reason: RevalidateFailure,
  status?: number,
): boolean {
  if (reason !== 'http_error' || status === undefined) return false;
  return DECLINED_STATUSES.has(status) || (status >= 300 && status < 400);
}

/** Days a proof, or the owner's word, stands while a site keeps our crawler out, counted from the row's last verification. */
export const PROOF_STANDS_DAYS = 365;

/** Whether a row's last verification is on record and within PROOF_STANDS_DAYS. */
function verifiedInTime(days: number | null | undefined): boolean {
  return (
    typeof days === 'number' &&
    Number.isFinite(days) &&
    days >= 0 &&
    days <= PROOF_STANDS_DAYS
  );
}

/** Statuses a bot challenge or a security block is sent with: a page that is gone says so with another. */
const CHALLENGE_STATUSES: ReadonlySet<number> = new Set([401, 403, 429, 503]);

/** The fields of a row the earlier-proof rule reads. */
export type ProvedSite = {
  url: string;
  evidence: WebsiteEvidence;
  /** The page the row's proof was read on; null when none is recorded. */
  evidenceUrl: string | null;
  /** A pass has checked the row at the address it holds, and none has taken it off since. */
  everChecked?: boolean;
  /** Days since a pass last read the site and found the row verified; null when none has. */
  verifiedDaysAgo?: number | null;
};

/**
 * Whether a row may stand on its earlier proof through a pass that read
 * nothing: its site answered with a challenge and a pass verified it within
 * PROOF_STANDS_DAYS. Never a bare `registry` row: nothing was read on its site.
 * Nor a row whose proof page is not on the site it lists: a row moved to
 * another address loses its proof page, so the proof was read somewhere else.
 * A site chosen with no proof holds no such page: it stands once a pass has
 * checked it at the address it holds. A move clears that check too, but for
 * an owner's move that keeps the row live.
 */
export function standsOnEarlierProof(
  row: ProvedSite,
  failure: { reason: RevalidateFailure; status?: number; challenged?: boolean },
): boolean {
  if (failure.reason !== 'http_error' || failure.challenged !== true) {
    return false;
  }
  if (failure.status === undefined || !CHALLENGE_STATUSES.has(failure.status)) {
    return false;
  }
  if (row.evidence === 'registry') return false;
  if (statusForEvidence(row.evidence) !== 'verified') return false;
  const site = siteAt(row.url);
  if (site === null) return false;
  const readThere = row.evidenceUrl
    ? siteAt(row.evidenceUrl) === site
    : CHOSEN_EVIDENCE.has(row.evidence) && row.everChecked === true;
  return readThere && verifiedInTime(row.verifiedDaysAgo);
}

/** Whether a listed row stands on the owner's word through a robots ban of the site's own: an address they pinned by hand, verified within PROOF_STANDS_DAYS. */
function standsOnOwnersWord(input: RevalidateInput): boolean {
  const { outcome } = input;
  return (
    !outcome.ok &&
    outcome.reason === 'blocked_by_robots' &&
    outcome.ownBan === true &&
    input.evidence === 'manual' &&
    input.pinned === true &&
    input.status === 'verified' &&
    verifiedInTime(input.verifiedDaysAgo)
  );
}

/** A page's address without its query, fragment or trailing slash; null when it will not parse. */
function pageOf(url: string): string | null {
  try {
    const { origin, pathname } = new URL(url);
    return `${origin}${pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** The fields of a row the proof-page rule reads. */
export type OwnerSite = {
  url: string;
  evidence: WebsiteEvidence;
  /** The owner chose the address by hand. */
  pinned: boolean;
  /** The page the row's proof was read on. */
  evidenceUrl: string | null;
};

/**
 * The page to ask when an owner's site declines our crawler its homepage: the
 * row's proof page, another page of the same site. Only for an address the
 * owner pinned, at a tier no heuristic unpublishes; null when there is no such
 * page to ask.
 */
export function proofPageToAsk(
  row: OwnerSite,
  failure: { reason: RevalidateFailure; status?: number },
): string | null {
  if (!row.pinned || !TERMINAL_EVIDENCE.has(row.evidence)) return null;
  if (!declinedOurCrawler(failure.reason, failure.status)) return null;
  const { evidenceUrl } = row;
  if (!evidenceUrl || pageOf(evidenceUrl) === pageOf(row.url)) return null;
  const site = siteAt(row.url);
  return site !== null && siteAt(evidenceUrl) === site ? evidenceUrl : null;
}

/** Whether the page of a row whose site was chosen with no proof shows nothing to link to: a holding page, or another host's page. */
function chosenHeld(input: RevalidateInput): boolean {
  return (
    CHOSEN_EVIDENCE.has(input.evidence) &&
    Boolean(input.placeholder || input.servedElsewhere)
  );
}

/** `manual` is an owner decision about identity; a dead URL does not overturn
 *  it, so the row is marked dead without touching the evidence tier. */
function nextEvidence(
  current: WebsiteEvidence,
  proposed: WebsiteEvidence,
): WebsiteEvidence {
  if (current === 'manual') return current;
  return evidenceRank(proposed) > evidenceRank(current) ? proposed : current;
}

/** The stored columns a merge has to reconcile against. */
export type StoredWebsite = {
  url: string;
  evidence: WebsiteEvidence;
  evidenceUrl: string | null;
  confidence: string | null;
};

/** Exactly what to write for one row, every column resolved. */
export type MergedWebsite = {
  url: string;
  status: WebsiteStatus;
  evidence: WebsiteEvidence;
  evidenceUrl: string | null;
  confidence: string;
  failureCount: number;
  /** False when a first failed read left the row as it was: `checked_at` stays, and with it the row's place at the head of the cursor. */
  stampCheckedAt: boolean;
  bumpVerifiedAt: boolean;
  /** The site was read and the row left unverified: the proof an earlier pass dated no longer stands. */
  clearVerifiedAt: boolean;
};

/**
 * Reconcile a revalidation result with the row as it was read.
 *
 * This exists because the reconciliation used to live in SQL `CASE`
 * expressions, where nothing could test it — and three separate defects
 * settled there across two review rounds, each one a column written when it
 * should have been left alone: evidence_url wiped on every pass, status
 * clobbered back to a stale tier, and the URL written past a concurrent
 * update. Here the rules are ordinary code with ordinary tests, and the writer
 * becomes a plain assignment guarded by an optimistic lock.
 */
export function mergeRevalidation(
  stored: StoredWebsite,
  result: RevalidateResult,
): MergedWebsite {
  const resultConfidence = Number(result.confidence);
  return {
    url: result.url,
    status: result.status,
    evidence: result.evidence,
    // Absence of new proof is not proof of absence: a pass that finds nothing
    // returns null here, and overwriting with it destroyed the audit trail that
    // first-pass-only probing can never rebuild.
    evidenceUrl: result.evidenceUrl ?? stored.evidenceUrl,
    // Tracks `evidence` exactly, in BOTH directions. It used to be monotonic,
    // on the reasoning that revalidate could never propose a lower tier — which
    // stopped being true when registry_confirmed became revocable. A stored
    // 0.970 left behind on a row demoted to `registry` is not cosmetic: it is
    // the column upgradeOnlyPredicateSql compares, so every later correction
    // the registry publishes for that company is silently discarded, forever.
    confidence: resultConfidence.toFixed(3),
    failureCount: result.failureCount,
    stampCheckedAt: result.checkedAt,
    bumpVerifiedAt: result.verified,
    clearVerifiedAt: result.live && !result.verified,
  };
}

/** Apply one revalidation pass to a single row. */
export function revalidate(input: RevalidateInput): RevalidateResult {
  const base = {
    evidenceUrl: null as string | null,
    checkedAt: true as const,
  };

  if (!input.outcome.ok) {
    const reason = input.outcome.reason;
    const status = input.outcome.status;
    const answered = hostAnswered(reason, status);
    /** An earlier pass took the row off. */
    const takenOff = TAKEN_OFF.includes(input.status);

    // An owner's site that declines our crawler its homepage and still serves
    // it the row's proof page is live: a page of the site was fetched and
    // answered, which is what a stamped check means. The pass that cannot
    // read the proof page either takes the failure path below.
    const keptOnProofPage =
      input.proofPageAnswered === true &&
      proofPageToAsk(
        {
          url: input.storedUrl,
          evidence: input.evidence,
          pinned: input.pinned === true,
          evidenceUrl: input.proofPage ?? null,
        },
        { reason, status },
      ) !== null;
    if (keptOnProofPage) {
      const kept = statusForEvidence(input.evidence);
      return {
        ...base,
        url: input.storedUrl,
        status: kept,
        evidence: input.evidence,
        confidence: evidenceConfidence(input.evidence).toFixed(3),
        failureCount: 0,
        verified: kept === 'verified',
        live: true,
        hostAnswered: true,
        note: `live on its proof page; the homepage would not serve our crawler (${reason} ${status})`,
      };
    }

    // A challenge leaves a listed row listed, its proof date unmoved; an operator's pass may put back one taken off.
    const challenged = input.outcome.challenged === true;
    if (
      standsOnEarlierProof(
        {
          url: input.storedUrl,
          evidence: input.evidence,
          evidenceUrl: input.proofPage ?? null,
          // The failed read that took a row off stamped it too: no check of its site.
          everChecked: input.everChecked === true && !takenOff,
          verifiedDaysAgo: input.verifiedDaysAgo,
        },
        { reason, status, challenged },
      )
    ) {
      const listed = input.status === 'verified';
      // Never a `name_and_place` row: its proof is re-read on every pass, and a row found without it keeps its tier.
      const putBack =
        takenOff &&
        input.relistChallenged === true &&
        input.evidence !== 'name_and_place';
      if (listed || putBack) {
        const days = Math.floor(input.verifiedDaysAgo ?? 0);
        // A site chosen with no proof has none to name: a pass checked it.
        const stoodOn = CHOSEN_EVIDENCE.has(input.evidence)
          ? 'check made'
          : 'proof read';
        return {
          ...base,
          url: input.storedUrl,
          status: 'verified',
          evidence: input.evidence,
          confidence: evidenceConfidence(input.evidence).toFixed(3),
          // The site answered and stands: a failure an earlier pass counted against the row is not borne out.
          failureCount: 0,
          verified: false,
          live: false,
          hostAnswered: true,
          earlierProof: listed ? 'kept' : 'relisted',
          note: `not read: the site answered with a challenge (${reason}${status ? ` ${status}` : ''}); ${listed ? 'kept' : 'put back'} on the ${stoodOn} ${days} days ago`,
        };
      }
    }

    // Nothing was read, so the date the owner's word stands on does not move.
    if (standsOnOwnersWord(input)) {
      return {
        ...base,
        url: input.storedUrl,
        status: 'verified',
        evidence: input.evidence,
        confidence: evidenceConfidence(input.evidence).toFixed(3),
        failureCount: 0,
        verified: false,
        live: false,
        hostAnswered: true,
        keptOnOwnersWord: true,
        note: `not read: robots.txt keeps our reader out; kept on the owner's word, verified ${Math.floor(input.verifiedDaysAgo ?? 0)} days ago`,
      };
    }

    // ONE failure path, with the three exceptions above. Whether the host refused
    // us or never answered at all, the stored URL was not read, so the row
    // moves toward being written off.
    const failureCount = input.failureCount + 1;
    const detail = `${reason}${status ? ` ${status}` : ''}${challenged ? ', a challenge' : ''}${answered ? ', host answered but the page was not read' : ''}`;
    // One failed read proves nothing: the row is left as it was, and unstamped, so the next pass reads it first.
    if (!takenOff && failureCount < HIDE_AFTER_FAILURES) {
      return {
        ...base,
        checkedAt: false,
        url: input.storedUrl,
        status: input.status,
        evidence: input.evidence,
        confidence: evidenceConfidence(input.evidence).toFixed(3),
        failureCount,
        verified: false,
        live: false,
        hostAnswered: answered,
        note: `failure ${failureCount}/${DEAD_AFTER_FAILURES} (${detail}); left as it was for the next pass`,
      };
    }
    // From the second it comes off, and that pass is stamped: `unreachable`
    // rather than `input.status`, as a failed row stamped `verified` would
    // satisfy the render gate and publish a link no pass has reached.
    // A dead row stays dead, whatever its count.
    const dead = input.status === 'dead' || failureCount >= DEAD_AFTER_FAILURES;
    return {
      ...base,
      url: input.storedUrl,
      status: dead ? 'dead' : 'unreachable',
      evidence: input.evidence,
      confidence: evidenceConfidence(input.evidence).toFixed(3),
      failureCount,
      verified: false,
      live: false,
      hostAnswered: answered,
      note: dead
        ? `dead after ${failureCount} consecutive failures (${detail})`
        : `failure ${failureCount}/${DEAD_AFTER_FAILURES} (${detail})`,
    };
  }

  // Live. Promote on whatever proof the page carried, strongest first.
  let evidence = input.evidence;
  let evidenceUrl: string | null = null;
  let note = 'live; no disclosure found, identity rests on the registry join';

  // A directory listing is not a company's website, whatever it prints on it.
  // Endole, OpenCorporates and the Companies House service all show the
  // registration number, so the crn check fires on exactly the hosts the
  // deny-list exists to reject — and it runs first, so without this guard the
  // listing is promoted to crn_on_page and published. Suppressing the whole
  // promotion block, rather than clamping status afterwards, is what stops the
  // tier being written at all: a stored 0.970 on a listing would then block
  // the registry from ever replacing that URL.
  if (input.onAggregator) {
    // Withdraw a stale confirmation as well as refusing a new one. The page
    // that supported the rung is now a directory listing, so the claim is no
    // longer backed by anything — and a latched 0.970 would block the registry
    // from ever replacing this URL, which is the freeze the confidence and
    // discoveryRank work elsewhere exists to prevent.
    if (evidence === 'registry_confirmed') evidence = 'registry';
    note = 'live; directory or profile listing, not a company website';
  } else if (chosenHeld(input)) {
    // Promotes nothing, as a directory does: a later pass that finds the site back records any proof.
    note = input.placeholder
      ? 'live; holding page'
      : 'live; served from a host that names no company of the row';
  } else if (input.crnFoundAt) {
    evidence = nextEvidence(evidence, 'crn_on_page');
    evidenceUrl = input.crnFoundAt;
    note = 'live; registered number found on the site';
  } else if (input.postcodeConfirms && CONFIRMABLE.has(evidence)) {
    // Record the postcode proof page if this pass found one. Disclosure
    // probing is first-pass-only, so a page not captured here can never be
    // recovered — and this branch outranks the postcode branch below, so
    // without this a confirmed row would carry no proof pointer at all.
    // The one revocable rung. Gated to `registry` and its own tier because it
    // corroborates a claim an exact company-number join already made; standing
    // alone behind a search result the same signal is far weaker.
    evidence = 'registry_confirmed';
    evidenceUrl = input.postcodeFoundAt ?? null;
    note = 'live; registered office postcode found on the site';
  } else if (input.confirmation === 'holds' && CONFIRMABLE.has(evidence)) {
    evidence = 'registry_confirmed';
    evidenceUrl = input.confirmationAt ?? null;
    note = 'live; what confirmed the register is still on the site';
  } else if (
    evidence === 'registry_confirmed' &&
    // A thin homepage shows no address either way; a re-check that read the site as gone decides it.
    (!input.pageTooThin || input.confirmation === 'gone') &&
    // Unread is not gone: a page that would not load withdraws nothing.
    input.confirmation !== 'unknown'
  ) {
    evidenceUrl = input.postcodeFoundAt ?? null;
    // The address was there and is not any more: the site was rebuilt, the
    // domain changed hands, or the company moved. Upgrade-only applies
    // to DISCOVERY; revalidation is the one thing allowed to move a row down,
    // and leaving this rung latched would publish a link whose page no longer
    // names the company — the exact decay this tier exists to catch.
    evidence = 'registry';
    note =
      input.confirmation === 'gone'
        ? 'live; nothing on the site confirms the register any more, confirmation withdrawn'
        : 'live; registered office postcode no longer on the site, confirmation withdrawn';
  } else if (evidence === 'name_and_place') {
    // Its proof is the re-check's: a postcode alone moves nothing, nor its proof page.
    if (input.nameAndPlace === 'holds') {
      evidenceUrl = input.nameAndPlaceAt ?? null;
      note = 'live; name or officer, and place, still on the site';
    }
  } else if (input.postcodeFoundAt) {
    evidence = nextEvidence(evidence, 'postcode_on_page');
    evidenceUrl = input.postcodeFoundAt;
    note = 'live; registered office postcode found on the site';
  }

  // Only adopt the variant when the stored URL is not itself the one that
  // answered — otherwise a working URL churns for no reason.
  const url =
    input.attemptedUrl && input.attemptedUrl !== input.storedUrl
      ? input.attemptedUrl
      : input.storedUrl;
  if (url !== input.storedUrl) {
    note += `; stored url did not answer, adopted ${url}`;
  }

  // A row that was dead and now answers comes back at whatever its evidence
  // supports, rather than staying dead because it once failed.
  //
  // Unless there is no site there. A parked, for-sale or directory page answers
  // 200 quite happily, so liveness cannot see it and the row would keep its
  // verified status and its published link. Held at `candidate` — the review
  // backlog — with the evidence tier untouched, exactly as the dead path leaves
  // `manual` alone: this says nothing about whose domain it is, only that there
  // is currently nothing on it worth linking to. A later pass that finds a real
  // site restores the row on its own.
  let status: WebsiteStatus = statusForEvidence(evidence);
  // Certain: nothing renders off a directory, including an owner's choice —
  // if an owner really wants a listing linked they can say so with a URL that
  // is not on the deny-list.
  if (input.onAggregator) {
    status = 'candidate';
    note += '; held back from rendering';
  } else if (input.looksParked && !TERMINAL_EVIDENCE.has(evidence)) {
    // Heuristic: exempts the two tiers a phrase match has no business
    // overturning.
    status = 'candidate';
    note += '; parked page, held back from rendering';
  } else if (chosenHeld(input)) {
    // Held, never demoted, as a parked page is: a pass that finds the site back restores it.
    status = 'candidate';
    note += '; held back from rendering';
  } else if (evidence === 'name_and_place' && input.nameAndPlace === 'gone') {
    // Held, never demoted: the tier stays, so a pass that reads the proof again restores it.
    status = 'candidate';
    note += '; name or place no longer on the site, held back from rendering';
  } else if (
    evidence === 'name_and_place' &&
    input.nameAndPlace !== 'holds' &&
    input.status !== 'verified'
  ) {
    // Unread: only a published row stays published, and only a read proof restores one.
    status = 'candidate';
    note += '; name or place not read this pass, held back until it is';
  }

  return {
    ...base,
    url,
    status,
    evidence,
    confidence: evidenceConfidence(evidence).toFixed(3),
    evidenceUrl,
    failureCount: 0,
    verified: status === 'verified',
    live: true,
    hostAnswered: true,
    note,
  };
}
