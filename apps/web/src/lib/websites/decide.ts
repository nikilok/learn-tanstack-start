/**
 * Pure decision function for company website discovery. Maps an existing
 * company_websites row + a proposed finding to one of three actions. No I/O.
 *
 * The ladder is upgrade-only, mirroring lib/phase5/decide.ts: a weaker
 * discoverer can never overwrite a stronger one's answer, so the order the
 * importers and sweeps run in cannot change the result.
 *
 * Revalidation (demoting a live `verified` row to `dead`) is deliberately NOT
 * routed through here — it is a liveness check, not a discovery, and it is the
 * one legitimate way a row moves down the ladder.
 *
 * An address the owner pinned sits outside the ladder: a finding about
 * another site never moves the row, whatever its tier. Its tier is untouched,
 * so a finding about the pinned site itself is still decided on the ladder.
 */

import { isSameSite } from './normalise-url';

export type WebsiteEvidence =
  | 'manual'
  | 'crn_on_page'
  /** A registry URL the site itself confirms: its homepage carries the
   *  company's REGISTERED OFFICE POSTCODE, or the re-walk read that postcode
   *  on a page naming the company in full, or the two-signal rule on the site.
   *  Published — see publishable.ts, which records both the measurement and
   *  the fact that it shipped on a product judgement rather than on clearing
   *  the scorer's bar. Do not quote a precision figure for this tier from
   *  here.
   *
   *  Unlike every other rung it is REVOCABLE: revalidation lowers it back to
   *  `registry` when a later pass reads the site and finds none of them. */
  | 'registry_confirmed'
  | 'registry'
  /** Published only in part: a search-found row whose postcode few mapped
   *  companies share (publishable.ts). Not revocable on page content. */
  | 'postcode_on_page'
  /** A search-found site the two-signal rule proved (name-and-place.ts):
   *  published, and held back by the sweep while the proof is gone. */
  | 'name_and_place'
  /** A search-found site the fallback job chose where no proof reached the
   *  company (fallback.ts): lands verified, publishes only through its own
   *  arm, and never replaces a dead row's url. */
  | 'assessed'
  /** A search-found site a review accepted where no proof reached the
   *  company (reviewed.ts): lands verified, publishes only through its own
   *  arm, and never replaces a dead row's url. */
  | 'reviewed'
  | 'llm_adjudicated'
  | 'registry_unconfirmed'
  | 'domain_similarity'
  | 'none';

export type WebsiteStatus =
  | 'pending'
  | 'verified'
  | 'candidate'
  /** Tried and could not be reached on two passes in a row, but not yet written
   *  off. Its own status rather than a flag on `verified` because `checked_at`
   *  is the sweep CURSOR and is stamped from a row's second failure — so a
   *  failed row left as `verified` satisfies the render gate and ships a link
   *  we could not reach. Measured: a 30-row sweep produced 25 live and 29
   *  renderable. The first failure stamps nothing and leaves the row as it was. */
  | 'unreachable'
  | 'none'
  | 'dead';

export type ExistingWebsite = {
  url: string | null;
  status: WebsiteStatus;
  evidence: WebsiteEvidence;
  /** Which discoverer wrote this row; a source may revise its own answer. */
  source: string | null;
  /** The owner chose this address by hand: no discoverer moves the row off it. */
  pinned?: boolean;
};

export type ProposedWebsite = {
  url: string | null;
  evidence: WebsiteEvidence;
  source: string;
};

export type DecideWebsiteResult =
  | { action: 'update' }
  | { action: 'keep' }
  | { action: 'conflict' };

/**
 * The whole ladder, weakest rung first. Rank is the index and confidence is
 * read straight off the rung, so the two orderings are one declaration rather
 * than two maps an agreement test has to police (apps/web/CLAUDE.md: prefer
 * structural impossibility over an agreement test). The SQL upgrade guard
 * compares stored confidence, so its ordering comes from here too.
 *
 * Tiers sharing a rung tie deliberately, as phase5's ladder ties
 * fuzzy_edit/token_sim: `registry_unconfirmed` is a registry row whose own
 * company name does not recognisably match Companies House, which is worth no
 * more and no less than an LLM's opinion.
 *
 * `manual` is terminal — an owner decision outranks every discoverer. Two
 * boundaries sit on it: VERIFIED_FLOOR, at or above which a row lands
 * `verified`, and DEAD_ROW_FLOOR, at or above which the answer is backed by
 * something found on the page or by an exact registry join.
 */
const LADDER: { tiers: WebsiteEvidence[]; confidence: number }[] = [
  { tiers: ['none'], confidence: 0 },
  { tiers: ['domain_similarity'], confidence: 0.4 },
  { tiers: ['registry_unconfirmed', 'llm_adjudicated'], confidence: 0.6 },
  // Below every proof, so any number, postcode or two-signal proof found later replaces it.
  { tiers: ['assessed'], confidence: 0.75 },
  // Below every proof too, and above the fallback's choice.
  { tiers: ['reviewed'], confidence: 0.8 },
  { tiers: ['postcode_on_page'], confidence: 0.85 },
  // Above the postcode tier, so the sweep's postcode check never trades it for one that publishes less.
  { tiers: ['name_and_place'], confidence: 0.9 },
  { tiers: ['registry'], confidence: 0.95 },
  { tiers: ['registry_confirmed'], confidence: 0.97 },
  { tiers: ['crn_on_page'], confidence: 0.99 },
  { tiers: ['manual'], confidence: 1 },
];

const RANK = new Map<WebsiteEvidence, number>();
const CONFIDENCE = new Map<WebsiteEvidence, number>();
for (const [rank, rung] of LADDER.entries()) {
  if (rank > 0 && rung.confidence <= LADDER[rank - 1].confidence) {
    throw new Error(
      `Website ladder rung ${rank} (${rung.tiers.join('/')}) has confidence ${rung.confidence}, which does not exceed the rung below it. Stored confidence is what the SQL upgrade guard compares, so it must ascend with rank.`,
    );
  }
  for (const tier of rung.tiers) {
    RANK.set(tier, rank);
    CONFIDENCE.set(tier, rung.confidence);
  }
}

/** Rank of an evidence tier on the upgrade-only ladder. */
export function evidenceRank(evidence: WebsiteEvidence): number {
  return RANK.get(evidence) ?? 0;
}

/** Rank of the weakest tier whose rows land `verified`. */
const VERIFIED_FLOOR = evidenceRank('assessed');
/** Rank of the weakest tier that may replace a dead row's url: a proof found
 *  on the page or a registry join, never a choice between search results. */
const DEAD_ROW_FLOOR = evidenceRank('postcode_on_page');
/** DEAD_ROW_FLOOR's confidence, derived from the ladder so the SQL floor
 *  cannot drift from decideWebsite. */
const DEAD_ROW_FLOOR_CONFIDENCE = LADDER[DEAD_ROW_FLOOR].confidence;
/** VERIFIED_FLOOR's confidence, for the same reason. */
const VERIFIED_FLOOR_CONFIDENCE = LADDER[VERIFIED_FLOOR].confidence;

/** Tiers whose site was chosen with no proof on it, read off the ladder: the
 *  ones that land verified below the dead-row floor. Such a site never takes
 *  a dead row's place, and the sweep holds its row back while its page shows
 *  nothing to link to. */
export const CHOSEN_EVIDENCE: ReadonlySet<WebsiteEvidence> = new Set(
  LADDER.slice(VERIFIED_FLOOR, DEAD_ROW_FLOOR).flatMap((rung) => rung.tiers),
);

/** Rank for comparing two DISCOVERIES, with the sweep's own confirmation
 *  collapsed away. See the comment in decideWebsite. */
function discoveryRank(evidence: WebsiteEvidence): number {
  return evidenceRank(
    evidence === 'registry_confirmed' ? 'registry' : evidence,
  );
}

/** Nominal confidence for an evidence tier. */
export function evidenceConfidence(evidence: WebsiteEvidence): number {
  return CONFIDENCE.get(evidence) ?? 0;
}

/** The status a finding lands in — only `verified` is ever rendered, and
 *  `candidate` is the review backlog. */
export function statusForEvidence(evidence: WebsiteEvidence): WebsiteStatus {
  if (evidence === 'none') return 'none';
  return evidenceRank(evidence) >= VERIFIED_FLOOR ? 'verified' : 'candidate';
}

/**
 * The same upgrade-only policy as a SQL predicate, for an
 * `ON CONFLICT DO UPDATE ... WHERE` clause.
 *
 * Emitted here rather than hand-written at the call site because a copied
 * predicate has already diverged once: decideWebsite gained same-source
 * corrections while the SQL still demanded a strictly higher confidence, so
 * every correction a registry published was accepted in process and then
 * silently discarded by the database. This is the `slugifiedSqlText` pattern
 * from @ss/db — one declaration, two consumers, no agreement test to forget.
 *
 * Mirrors decideWebsite clause for clause: `manual` is terminal; a pinned row
 * keeps its address; a stronger tier wins; an equal tier wins only when it is
 * the same source revising its own answer (a bare `=` leaves a NULL stored
 * source non-matching, exactly as the `existing.source &&` guard does in
 * process).
 */
export function upgradeOnlyPredicateSql(table = 'company_websites'): string {
  // The confidence of the rung `registry_confirmed` collapses to, so the SQL
  // compares the same DISCOVERY strength decideWebsite does. Without this the
  // collapse existed in process only: decideWebsite returned `update` for a
  // registry correcting a confirmed row, and then the ON CONFLICT predicate
  // silently threw the write away because 0.970 is neither below nor equal to
  // 0.950 — so the freeze the collapse was written to remove survived, with
  // no trace but a generic "rejected by the upgrade guard" count.
  const collapsed =
    `CASE WHEN ${table}.evidence = 'registry_confirmed'` +
    ` THEN ${evidenceConfidence('registry')}::numeric` +
    ` ELSE ${table}.confidence END`;
  return (
    `${table}.evidence <> 'manual'` +
    // Mirrors the pin, more strictly: a pinned row is written only at the
    // exact address it holds, so a writer that read it before it was pinned
    // cannot move it. A pin on a row with no address pins nothing.
    ` AND (${table}.url_pinned_at IS NULL OR ${table}.url IS NULL OR ${table}.url = excluded.url)` +
    ` AND (` +
    `${table}.confidence IS NULL` +
    ` OR ${collapsed} < excluded.confidence` +
    ` OR (${collapsed} = excluded.confidence AND ${table}.source = excluded.source)` +
    // Mirrors decideWebsite's dead-row branch INCLUDING its evidence floor:
    // only a proposal backed by a proof may displace a dead row, or an
    // unconfirmed guess replaces a proven number in the database even though
    // the in-process decision refused it.
    ` OR (${table}.status = 'dead' AND excluded.confidence >= ${DEAD_ROW_FLOOR_CONFIDENCE})` +
    `)` +
    // Mirrors the chosen tiers' hold, more strictly: no site chosen without a
    // proof is written over a dead row's address, compared exactly.
    ` AND (${table}.status = 'dead'` +
    ` AND excluded.confidence >= ${VERIFIED_FLOOR_CONFIDENCE}` +
    ` AND excluded.confidence < ${DEAD_ROW_FLOOR_CONFIDENCE}` +
    ` AND ${table}.url IS DISTINCT FROM excluded.url) IS NOT TRUE`
  );
}

/** Whether a row is pinned to an address and a URL names another site, so the owner's choice stands. A pin on a row with no address pins nothing. */
export function isPinnedElsewhere(
  existing: ExistingWebsite | null,
  url: string | null,
): boolean {
  return (
    existing?.pinned === true &&
    existing.url !== null &&
    !isSameSite(existing.url, url)
  );
}

/** Apply the upgrade-only policy to one company. */
export function decideWebsite(
  existing: ExistingWebsite | null,
  proposed: ProposedWebsite,
): DecideWebsiteResult {
  if (proposed.evidence === 'none' || !proposed.url) return { action: 'keep' };
  if (!existing) return { action: 'update' };

  // An address the owner pinned is theirs alone to move: a finding about
  // another site is not news, whatever its tier, and not a conflict to report.
  if (isPinnedElsewhere(existing, proposed.url)) return { action: 'keep' };

  // Terminal: an owner-set website is never replaced by a discoverer, and a
  // discoverer agreeing with it is not news.
  if (existing.evidence === 'manual' && proposed.evidence !== 'manual') {
    return isSameSite(existing.url, proposed.url)
      ? { action: 'keep' }
      : { action: 'conflict' };
  }

  // Identity evidence is evidence about a URL. Once the sweep has established
  // that URL no longer resolves, the evidence is moot and must not outrank a
  // fresh address — otherwise a row promoted to `crn_on_page` (0.99) whose
  // company moved domain is frozen on the dead URL forever, because every
  // monthly import proposes the new one at `registry` (0.95) and loses.
  //
  // The floor is the point. Without one, ANY proposal beat a dead row,
  // including `registry_unconfirmed` — the tier that means "the registry's name
  // for this company does not match Companies House". Since two timeouts are
  // enough to mark a row dead, a live site with a proven number could be
  // replaced by an unconfirmed guess at someone else's address, and the proof
  // page destroyed with it. Only evidence backed by a proof may displace a
  // dead row: a row that lands verified without one (`assessed`, `reviewed`)
  // may not, whatever tier the dead row holds.
  if (existing.status === 'dead' && !isSameSite(existing.url, proposed.url)) {
    if (evidenceRank(proposed.evidence) >= DEAD_ROW_FLOOR) {
      return { action: 'update' };
    }
    // Before the ladder, which would let one outrank a weaker dead row.
    if (CHOSEN_EVIDENCE.has(proposed.evidence)) return { action: 'keep' };
  }

  // `registry_confirmed` is `registry` plus a page check the SWEEP adds, not a
  // stronger discovery claim, so for deciding between two DISCOVERIES the two
  // rungs are one. Without this collapse a registry proposal (rank 4) always
  // lost to a confirmed row (rank 5), the equal-rank same-source branch below
  // became unreachable, and a provider that moved domain could never have its
  // URL corrected by the registry that published it — the exact freeze that
  // branch's comment says it exists to prevent. The sweep re-confirms or
  // withdraws the rung on the next pass either way.
  const eRank = discoveryRank(existing.evidence);
  const pRank = discoveryRank(proposed.evidence);
  if (pRank > eRank) return { action: 'update' };
  if (pRank < eRank) return { action: 'keep' };

  // Same strength, same site: nothing to do.
  if (isSameSite(existing.url, proposed.url)) return { action: 'keep' };

  // Same strength, different site. Which of the two cases this is depends
  // entirely on the source. One source revising the address it published last
  // month is the COMMON case (providers move domains), and treating it as a
  // standoff would freeze the stale value forever, since a demotion to 'dead'
  // never lowers `evidence` and so never lets the correction back in.
  if (existing.source && existing.source === proposed.source) {
    return { action: 'update' };
  }
  // Two different sources naming different sites really is a disagreement, and
  // is surfaced rather than settled by whichever happened to run first.
  return { action: 'conflict' };
}
