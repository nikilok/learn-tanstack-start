import { describe, expect, test } from 'bun:test';

import type { WebsiteEvidence, WebsiteStatus } from './decide.ts';
import {
  CHOSEN_EVIDENCE,
  decideWebsite,
  evidenceConfidence,
  evidenceRank,
  statusForEvidence,
  upgradeOnlyPredicateSql,
} from './decide.ts';
import type { RevalidateFailure, RevalidateInput } from './revalidate.ts';
import {
  awaitsSecondRead,
  mergeRevalidation,
  PROOF_STANDS_DAYS,
  revalidate,
  standsOnEarlierProof,
} from './revalidate.ts';

/**
 * Property tests over the whole revalidation state machine.
 *
 * Three review rounds produced 35 findings, and nine of the last fifteen were
 * regressions from fixing earlier ones. The reason is that the machine has six
 * interacting dimensions — status, evidence, failure count, fetch outcome, HTTP
 * status, disclosure result — with its transitions spread across four modules,
 * so a fix that satisfies one finding quietly violates an invariant reached by
 * a different route.
 *
 * The findings kept landing on the same three properties. Asserting them across
 * the enumerated state space, rather than testing transitions one at a time, is
 * what turns the next regression into a failing test instead of the next
 * review's finding.
 */

const STATUSES: WebsiteStatus[] = [
  'pending',
  'verified',
  'candidate',
  'unreachable',
  'none',
  'dead',
];

const EVIDENCES: WebsiteEvidence[] = [
  'none',
  'domain_similarity',
  'registry_unconfirmed',
  'llm_adjudicated',
  'assessed',
  'reviewed',
  'postcode_on_page',
  'name_and_place',
  'registry',
  'registry_confirmed',
  'crn_on_page',
  'manual',
];

const RECHECKS: RevalidateInput['nameAndPlace'][] = [
  undefined,
  'holds',
  'gone',
  'unknown',
];

const CONFIRMATIONS: RevalidateInput['confirmation'][] = [
  undefined,
  'holds',
  'gone',
  'unknown',
];

const FAILURES: { reason: RevalidateFailure; status?: number }[] = [
  { reason: 'dns_or_refused' },
  { reason: 'tls' },
  { reason: 'timeout' },
  { reason: 'private_address' },
  { reason: 'blocked_by_robots' },
  { reason: 'not_html' },
  { reason: 'too_large' },
  { reason: 'address_paused' },
  { reason: 'http_error', status: 403 },
  { reason: 'http_error', status: 404 },
  { reason: 'http_error', status: 410 },
  { reason: 'http_error', status: 429 },
  { reason: 'http_error', status: 503 },
];

const STORED_URL = 'https://www.example.co.uk';

type Case = {
  label: string;
  input: RevalidateInput;
};

/** Every (stored state × outcome × disclosure) combination the sweep can reach. */
function* allCases(): Generator<Case> {
  const outcomes: { label: string; outcome: RevalidateInput['outcome'] }[] = [
    { label: 'ok', outcome: { ok: true } },
    ...FAILURES.map((f) => ({
      label: `${f.reason}${f.status ? `/${f.status}` : ''}`,
      outcome: { ok: false as const, ...f },
    })),
  ];
  const disclosures = [
    { label: 'nothing', crnFoundAt: null, postcodeFoundAt: null },
    { label: 'crn', crnFoundAt: `${STORED_URL}/terms`, postcodeFoundAt: null },
    {
      label: 'postcode',
      crnFoundAt: null,
      postcodeFoundAt: `${STORED_URL}/contact`,
    },
  ];

  // Page-shape signals, enumerated alongside the disclosure findings. Leaving
  // them permanently undefined meant the machine's only DOWNWARD transition —
  // and the only thing that can unpublish a live row — sat outside every
  // invariant below.
  const pageShapes = [
    {
      label: 'plain',
      postcodeConfirms: false,
      onAggregator: false,
      looksParked: false,
      placeholder: false,
      servedElsewhere: false,
    },
    {
      label: 'corroborated',
      postcodeConfirms: true,
      onAggregator: false,
      looksParked: false,
      placeholder: false,
      servedElsewhere: false,
    },
    {
      label: 'parked',
      postcodeConfirms: false,
      onAggregator: false,
      looksParked: true,
      placeholder: true,
      servedElsewhere: false,
    },
    {
      label: 'aggregator',
      postcodeConfirms: false,
      onAggregator: true,
      looksParked: false,
      placeholder: false,
      servedElsewhere: false,
    },
    {
      label: 'confirmed+aggregator',
      postcodeConfirms: true,
      onAggregator: true,
      looksParked: false,
      placeholder: false,
      servedElsewhere: false,
    },
    {
      label: 'confirmed+parked',
      postcodeConfirms: true,
      onAggregator: false,
      looksParked: true,
      placeholder: true,
      servedElsewhere: false,
    },
    // A holding page that is not parked: closed, or down for maintenance.
    {
      label: 'holding',
      postcodeConfirms: false,
      onAggregator: false,
      looksParked: false,
      placeholder: true,
      servedElsewhere: false,
    },
    {
      label: 'confirmed+holding',
      postcodeConfirms: true,
      onAggregator: false,
      looksParked: false,
      placeholder: true,
      servedElsewhere: false,
    },
    // A page served from a host that names no company of the row's.
    {
      label: 'elsewhere',
      postcodeConfirms: false,
      onAggregator: false,
      looksParked: false,
      placeholder: false,
      servedElsewhere: true,
    },
    {
      label: 'confirmed+elsewhere',
      postcodeConfirms: true,
      onAggregator: false,
      looksParked: false,
      placeholder: false,
      servedElsewhere: true,
    },
  ];

  for (const status of STATUSES) {
    for (const evidence of EVIDENCES) {
      for (const failureCount of [0, 1, 2]) {
        for (const o of outcomes) {
          for (const d of disclosures) {
            // Disclosure findings only exist when a page was actually read.
            if (!o.outcome.ok && d.label !== 'nothing') continue;
            for (const p of pageShapes) {
              // Nor do page-shape signals: there is no page to shape.
              if (!o.outcome.ok && p.label !== 'plain') continue;
              for (const recheck of RECHECKS) {
                // A re-check reads a page too.
                if (!o.outcome.ok && recheck !== undefined) continue;
                for (const confirmation of CONFIRMATIONS) {
                  // As does a confirmation's.
                  if (!o.outcome.ok && confirmation !== undefined) continue;
                  yield {
                    label: `${status}/${evidence}/f${failureCount} + ${o.label} + ${d.label} + ${p.label} + recheck:${recheck ?? '-'} + confirmation:${confirmation ?? '-'}`,
                    input: {
                      storedUrl: STORED_URL,
                      evidence,
                      status,
                      failureCount,
                      attemptedUrl: STORED_URL,
                      outcome: o.outcome,
                      crnFoundAt: d.crnFoundAt,
                      postcodeFoundAt: d.postcodeFoundAt,
                      postcodeConfirms: p.postcodeConfirms,
                      onAggregator: p.onAggregator,
                      looksParked: p.looksParked,
                      placeholder: p.placeholder,
                      servedElsewhere: p.servedElsewhere,
                      nameAndPlace: recheck,
                      confirmation,
                    },
                  };
                }
              }
            }
          }
        }
      }
    }
  }
}

const CASES = [...allCases()];

describe('state machine invariants', () => {
  test('the enumeration is actually exercising the space', () => {
    expect(CASES.length).toBeGreaterThan(1000);
  });

  /** The row as stored, for a merge: the tier's own confidence and a proof page on file. */
  const storedFor = (c: Case) => ({
    url: STORED_URL,
    evidence: c.input.evidence,
    evidenceUrl: `${STORED_URL}/terms`,
    confidence: evidenceConfidence(c.input.evidence).toFixed(3),
  });

  /** Whether an earlier pass took the row off. */
  const takenOff = (c: Case) =>
    c.input.status === 'unreachable' || c.input.status === 'dead';

  /**
   * I1. The render gate is `status = 'verified' AND checked_at IS NOT NULL`.
   * So a pass that stamps a row 'verified' is publishing a link, and it may
   * only do that if it just fetched the stored URL and got a page back.
   *
   * This is the invariant the whole sweep exists to enforce, and it is the one
   * most often violated by a side door: a robots ban and a 403 both mean the
   * URL itself was never read.
   */
  test('I1 — only a successful fetch of the stored url may stamp a row as rendering', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const r = revalidate(c.input);
      if (r.status === 'verified' && r.checkedAt && !c.input.outcome.ok) {
        violations.push(c.label);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /**
   * I1b. The one failed pass that returns 'verified' is the first, of a row
   * already 'verified', and it writes the row back as it stood with one more
   * failure counted. Such a row renders as the last pass to read it left it,
   * and one no pass has read stays unstamped and does not render.
   */
  test('I1b — a failed fetch leaves a row verified only by leaving it as it was', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (c.input.outcome.ok) continue;
      const r = revalidate(c.input);
      if (r.status !== 'verified') continue;
      const stored = storedFor(c);
      const merged = mergeRevalidation(stored, r);
      const asItWas =
        c.input.status === 'verified' &&
        c.input.failureCount === 0 &&
        merged.failureCount === 1 &&
        !merged.stampCheckedAt &&
        !merged.bumpVerifiedAt &&
        !merged.clearVerifiedAt &&
        merged.url === stored.url &&
        merged.evidence === stored.evidence &&
        merged.evidenceUrl === stored.evidenceUrl &&
        merged.confidence === stored.confidence;
      if (!asItWas) violations.push(c.label);
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /**
   * I31. One failed read proves nothing about a site: of 1,150 rows it had
   * taken off, 708 answered a second read. So the first changes nothing but
   * the count, whatever status an earlier pass left, and stamps nothing.
   */
  test('I31 — a first failed read changes nothing but the count', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (c.input.outcome.ok || takenOff(c) || c.input.failureCount !== 0) {
        continue;
      }
      const r = revalidate(c.input);
      const stored = storedFor(c);
      const merged = mergeRevalidation(stored, r);
      if (
        r.live ||
        r.verified ||
        r.checkedAt ||
        merged.status !== c.input.status ||
        merged.failureCount !== 1 ||
        merged.stampCheckedAt ||
        merged.bumpVerifiedAt ||
        merged.clearVerifiedAt ||
        merged.url !== stored.url ||
        merged.evidence !== stored.evidence ||
        merged.evidenceUrl !== stored.evidenceUrl ||
        merged.confidence !== stored.confidence
      ) {
        violations.push(`${c.label} -> ${r.status}/f${r.failureCount}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /**
   * I32. That pass alone leaves the check unstamped. The stamp is what moves a
   * row to the back of the cursor's queue: an unstamped row is read first by
   * every pass, so a second kind of unstamped pass could hold the queue's head
   * for good.
   */
  test('I32 — every pass stamps the check but a first failed read', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const r = revalidate(c.input);
      const first =
        !c.input.outcome.ok && !takenOff(c) && c.input.failureCount === 0;
      if (r.checkedAt === first) violations.push(c.label);
      if (mergeRevalidation(storedFor(c), r).stampCheckedAt !== r.checkedAt) {
        violations.push(`${c.label}: the write disagrees`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /**
   * I33. The second failed read in a row takes a row off, and no failed read
   * brings one back: off, it waits for a read that answers.
   */
  test('I33 — from its second failure a row is off, and a failed read never brings it back', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (c.input.outcome.ok) continue;
      if (!takenOff(c) && c.input.failureCount === 0) continue;
      const r = revalidate(c.input);
      const off = r.status === 'unreachable' || r.status === 'dead';
      const stillDead = c.input.status !== 'dead' || r.status === 'dead';
      if (!off || !stillDead) violations.push(`${c.label} -> ${r.status}`);
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /**
   * I34. The selection reads first the rows that wait on a second read
   * (awaitsSecondRead), ahead of every other row. They are exactly the rows a
   * pass left unstamped, and the next pass to write such a row stamps it: no
   * row holds the head of the queue for more than one pass.
   */
  test('I34 — a pass leaves a row waiting on a second read exactly when it leaves it unstamped, and never twice', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const r = revalidate(c.input);
      const waits = awaitsSecondRead({
        status: r.status,
        failureCount: r.failureCount,
      });
      if (waits === r.checkedAt) {
        violations.push(`${c.label} -> ${r.status}/f${r.failureCount}`);
      }
      // A row that came in waiting never leaves waiting.
      if (awaitsSecondRead(c.input) && waits) {
        violations.push(`${c.label}: left waiting a second time`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /**
   * I2. Anything permanently broken must eventually be written off. If an
   * outcome is not a successful fetch, the row must move measurably closer to
   * `dead` — either its failure count rises or it is already there. A branch
   * that resets the counter makes DEAD_AFTER_FAILURES unreachable and leaves a
   * broken link published forever.
   */
  test('I2 — a failed fetch always moves the row toward dead', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (c.input.outcome.ok) continue;
      const r = revalidate(c.input);
      const progressed =
        r.failureCount > c.input.failureCount || r.status === 'dead';
      if (!progressed)
        violations.push(`${c.label} -> f${r.failureCount}/${r.status}`);
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /**
   * I3. Evidence is a claim about the stored URL, and it may only rise when
   * this pass actually found the proof. Anything else lets a tier drift upward
   * on no evidence at all.
   *
   * `postcodeConfirms` counts as proof — it is read off the page this pass
   * fetched, like the other two. It is listed explicitly rather than left
   * implicit so that adding a fourth signal fails here until someone decides
   * whether it is proof, which is the question this invariant exists to force.
   */
  test('I3 — evidence never rises without proof found this pass', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const r = revalidate(c.input);
      const foundSomething = Boolean(
        c.input.crnFoundAt ||
        c.input.postcodeFoundAt ||
        c.input.postcodeConfirms ||
        // Read off a page this pass fetched, as the other three are.
        c.input.confirmation === 'holds',
      );
      if (
        !foundSomething &&
        evidenceRank(r.evidence) > evidenceRank(c.input.evidence)
      ) {
        violations.push(`${c.label} -> ${r.evidence}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I4. The URL written is never invented: it is the stored one or the
   *  variant that answered. */
  test('I4 — the written url is always one we actually tried', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const r = revalidate(c.input);
      if (r.url !== c.input.storedUrl && r.url !== c.input.attemptedUrl) {
        violations.push(`${c.label} -> ${r.url}`);
      }
    }
    expect(violations).toEqual([]);
  });

  /** I5. A failed pass must never rewrite the URL: we learned nothing about
   *  where the company's site is, only that this one did not answer. */
  test('I5 — a failed pass leaves the url alone', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (c.input.outcome.ok) continue;
      const r = revalidate({
        ...c.input,
        attemptedUrl: 'https://variant.example',
      });
      if (r.url !== c.input.storedUrl) violations.push(c.label);
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I6. Confidence is the ladder's numeric proxy AND the column the SQL
   *  upgrade guards compare, so it must agree with the evidence tier written
   *  beside it — in both directions.
   *
   *  This invariant used to say "never slips backwards", which was safe only
   *  while revalidate could not lower a tier. Once registry_confirmed became
   *  revocable, monotonic confidence left 0.970 on a row demoted to `registry`
   *  and upgradeOnlyPredicateSql then rejected every correction the registry
   *  published for that company, permanently. Disagreement between the two
   *  columns is the defect; a decrease is not. */
  test('I6 — merged confidence always matches the merged evidence', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const r = revalidate(c.input);
      for (const stored of [null, '0.400', '0.950', '0.990', '1.000']) {
        const merged = mergeRevalidation(
          {
            url: c.input.storedUrl,
            evidence: c.input.evidence,
            evidenceUrl: null,
            confidence: stored,
          },
          r,
        );
        const expected = evidenceConfidence(merged.evidence).toFixed(3);
        if (merged.confidence !== expected) {
          violations.push(
            `${c.label} stored=${stored} -> ${merged.evidence}/${merged.confidence}, expected ${expected}`,
          );
        }
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I7. A proof page already on file is never destroyed by a pass that found
   *  nothing — disclosure probing is first-pass-only, so a wipe is permanent. */
  test('I7 — a stored proof page survives a pass that found nothing', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const r = revalidate(c.input);
      const merged = mergeRevalidation(
        {
          url: c.input.storedUrl,
          evidence: c.input.evidence,
          evidenceUrl: 'https://acme.co.uk/contact',
          confidence: '0.990',
        },
        r,
      );
      if (merged.evidenceUrl === null) violations.push(c.label);
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I8. `manual` is an owner decision about identity. Liveness may change the
   *  status, but nothing automatic may change the tier. */
  test('I8 — a manual tier is never overwritten', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (c.input.evidence !== 'manual') continue;
      const r = revalidate(c.input);
      if (r.evidence !== 'manual')
        violations.push(`${c.label} -> ${r.evidence}`);
    }
    expect(violations).toEqual([]);
  });
});

describe('decideWebsite invariants', () => {
  /**
   * I9. A dead row may be displaced by a fresh address, but only by evidence
   * backed by a proof. Without a floor, the weakest tier — "the registry's
   * name for this company does not match Companies House" — could replace a
   * proven company number at someone else's address, and two timeouts are
   * enough to make a row dead. Landing verified is not enough: `assessed` and
   * `reviewed` do and are no proof.
   */
  test('I9 — only proven evidence may displace a dead row', () => {
    const violations: string[] = [];
    for (const evidence of EVIDENCES) {
      const result = decideWebsite(
        {
          url: 'https://acme.co.uk',
          status: 'dead',
          evidence: 'crn_on_page',
          source: 'cqc',
        },
        { url: 'https://someone-else.co.uk', evidence, source: 'cqc' },
      );
      const displaced = result.action === 'update';
      const proven = evidenceRank(evidence) >= evidenceRank('postcode_on_page');
      if (displaced !== proven)
        violations.push(
          `${evidence} ${displaced ? 'displaced' : 'did not displace'} a dead row`,
        );
    }
    expect(violations).toEqual([]);
    expect(statusForEvidence('assessed')).toBe('verified');
    expect(statusForEvidence('reviewed')).toBe('verified');
  });

  /** I9b. Whatever tier a dead row holds, another address replaces it by a proof alone among the tiers that land verified: a site chosen without one never does, and a proof always does. */
  test('I9b — a dead row at any tier is displaced by a proof, never by a site chosen without one', () => {
    const violations: string[] = [];
    for (const held of EVIDENCES) {
      if (held === 'manual' || held === 'none') continue;
      for (const evidence of EVIDENCES) {
        for (const source of ['cqc', 'search']) {
          const result = decideWebsite(
            {
              url: 'https://acme.co.uk',
              status: 'dead',
              evidence: held,
              source: 'cqc',
            },
            { url: 'https://someone-else.co.uk', evidence, source },
          );
          const displaced = result.action === 'update';
          const proven =
            evidenceRank(evidence) >= evidenceRank('postcode_on_page');
          if (proven && !displaced) {
            violations.push(`${evidence} did not displace dead ${held}`);
          }
          if (CHOSEN_EVIDENCE.has(evidence) && displaced) {
            violations.push(`${evidence} displaced dead ${held}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  /** I10. The SQL guard's dead-row clause carries the floor decideWebsite
   *  uses, or the database accepts a write the in-process decision refused.
   *  On the address the guard is the stricter of the two: it compares the
   *  stored string, where the decision ignores `www.` and the scheme. */
  test('I10 — the SQL dead-row clause carries the evidence floor too', () => {
    const predicate = upgradeOnlyPredicateSql();
    expect(predicate).toContain("company_websites.status = 'dead'");
    expect(predicate).toMatch(/status = 'dead' AND excluded\.confidence >=/);
  });

  /** I10b. One site under two spellings is one address to the decision and two to the guard, which then holds a chosen site off a dead row: the safe direction, kept on purpose. */
  test('I10b — the guard is stricter than the decision on the address of a dead row', () => {
    const dead = {
      url: 'https://old-domain.co.uk',
      status: 'dead',
      evidence: 'assessed',
      source: 'search',
    } as const;
    // The decision: the dead row's own site, so the ladder decides.
    expect(
      decideWebsite(dead, {
        url: 'https://www.old-domain.co.uk',
        evidence: 'reviewed',
        source: 'search',
      }),
    ).toEqual({ action: 'update' });
    // Another site is held, as the guard holds both.
    expect(
      decideWebsite(dead, {
        url: 'https://www.new-domain.co.uk',
        evidence: 'reviewed',
        source: 'search',
      }),
    ).toEqual({ action: 'keep' });
    // The guard: any other string is another address.
    expect(upgradeOnlyPredicateSql()).toContain(
      'AND company_websites.url IS DISTINCT FROM excluded.url) IS NOT TRUE',
    );
  });
});

describe('state machine invariants — the revocable rung', () => {
  /** I11. The HEURISTIC may not overturn a registered number found on the site
   *  or an owner's decision: looksParked fires on any short page saying "coming
   *  soon", and neither tier should fall to a phrase match. */
  test('I11 — looksParked never unpublishes manual or crn_on_page', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (!c.input.looksParked || c.input.onAggregator) continue;
      if (c.input.evidence !== 'manual' && c.input.evidence !== 'crn_on_page') {
        continue;
      }
      const r = revalidate(c.input);
      if (c.input.outcome.ok && r.status !== 'verified') {
        violations.push(`${c.label} -> ${r.status}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I14. The CERTAIN signal has no exemptions and suppresses promotion, not
   *  just rendering. A directory listing prints the registration number, so the
   *  crn check fires on exactly the hosts the deny-list rejects — and a tier
   *  written off a listing would also pin the row's confidence, blocking the
   *  registry from ever replacing the URL. */
  test('I14 — a directory listing never renders and never promotes', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (!c.input.onAggregator || !c.input.outcome.ok) continue;
      const r = revalidate(c.input);
      if (r.status === 'verified') {
        violations.push(`${c.label} rendered`);
      }
      if (evidenceRank(r.evidence) > evidenceRank(c.input.evidence)) {
        violations.push(`${c.label} promoted to ${r.evidence}`);
      }
      // Not promoting is not enough: a row already at registry_confirmed that
      // now lands on a directory must LOSE the rung. Leaving it latched keeps
      // a claim no page supports, and its 0.970 blocks the registry from ever
      // replacing the URL.
      if (r.evidence === 'registry_confirmed') {
        violations.push(`${c.label} kept its confirmation`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I12. Only registry/registry_confirmed may move on the corroboration
   *  signal. It was measured on registry rows alone, where it confirms a claim
   *  an exact company-number join already made; standing behind anything else
   *  it is a far weaker thing. */
  test('I12 — corroboration only ever moves the two confirmable tiers', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const r = revalidate(c.input);
      if (r.evidence === c.input.evidence) continue;
      const confirmable =
        c.input.evidence === 'registry' ||
        c.input.evidence === 'registry_confirmed';
      // A move to/from registry_confirmed is only legitimate from those two.
      if (
        (r.evidence === 'registry_confirmed' ||
          c.input.evidence === 'registry_confirmed') &&
        !confirmable
      ) {
        violations.push(`${c.label} -> ${r.evidence}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I13. The withdrawal must be reversible with no state left behind: a row
   *  that loses corroboration and regains it must land exactly where it was,
   *  or the tier decays a little on every flap. */
  test('I13 — withdrawal then re-confirmation is a round trip', () => {
    const base = {
      storedUrl: 'https://www.example.co.uk',
      status: 'verified' as WebsiteStatus,
      failureCount: 0,
      attemptedUrl: 'https://www.example.co.uk',
      outcome: { ok: true } as const,
    };
    const withdrawn = revalidate({
      ...base,
      evidence: 'registry_confirmed',
      postcodeConfirms: false,
    });
    expect(withdrawn.evidence).toBe('registry');
    const regained = revalidate({
      ...base,
      evidence: withdrawn.evidence,
      postcodeConfirms: true,
    });
    expect(regained.evidence).toBe('registry_confirmed');
    expect(regained.confidence).toBe('0.970');
    expect(regained.status).toBe('verified');
  });
});

describe("state machine invariants — a confirmation's re-check", () => {
  const registryRung = (evidence: WebsiteEvidence) =>
    evidence === 'registry' || evidence === 'registry_confirmed';

  /** I21. A confirmation read again, or not read at all, never costs a row its rung: only one read as gone does. */
  test('I21 — a confirmation that holds or went unread withdraws nothing', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const { input } = c;
      if (input.evidence !== 'registry_confirmed' || !input.outcome.ok)
        continue;
      if (input.onAggregator) continue;
      if (input.confirmation !== 'holds' && input.confirmation !== 'unknown') {
        continue;
      }
      const r = revalidate(input);
      if (evidenceRank(r.evidence) < evidenceRank('registry_confirmed')) {
        violations.push(`${c.label} -> ${r.evidence}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I22. Read as gone, it is withdrawn exactly as a homepage address that disappeared is. */
  test('I22 — a confirmation read as gone decides as no re-check would', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (c.input.confirmation !== 'gone') continue;
      const r = revalidate(c.input);
      const without = revalidate({ ...c.input, confirmation: undefined });
      if (
        r.evidence !== without.evidence ||
        r.status !== without.status ||
        r.confidence !== without.confidence ||
        r.url !== without.url
      ) {
        violations.push(`${c.label} -> ${r.evidence}/${r.status}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I23. It moves the two registry rungs and no other row, whatever it read. */
  test('I23 — the re-check moves nothing but a registry row', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (c.input.confirmation === undefined) continue;
      if (registryRung(c.input.evidence)) continue;
      const r = revalidate(c.input);
      const without = revalidate({ ...c.input, confirmation: undefined });
      if (JSON.stringify(r) !== JSON.stringify(without)) {
        violations.push(`${c.label} moved`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I24. Withdrawn then read again lands exactly where it was. */
  test('I24 — a withdrawal then a re-check that reads the confirmation is a round trip', () => {
    const base = {
      storedUrl: STORED_URL,
      status: 'verified' as WebsiteStatus,
      failureCount: 0,
      attemptedUrl: STORED_URL,
      outcome: { ok: true } as const,
    };
    const withdrawn = revalidate({
      ...base,
      evidence: 'registry_confirmed',
      confirmation: 'gone',
    });
    expect(withdrawn).toMatchObject({
      evidence: 'registry',
      confidence: '0.950',
    });
    const regained = revalidate({
      ...base,
      evidence: withdrawn.evidence,
      confirmation: 'holds',
    });
    expect(regained).toMatchObject({
      evidence: 'registry_confirmed',
      confidence: '0.970',
      status: 'verified',
    });
  });

  /** I25. A homepage too thin to show an address protects a confirmation only from a pass that could not tell: a re-check that read the site as gone decides exactly as it would on a full page. */
  test('I25 — a thin homepage never overrules a re-check that read the site as gone', () => {
    const overruled: string[] = [];
    const unprotected: string[] = [];
    for (const c of CASES) {
      const { input } = c;
      const thin = revalidate({ ...input, pageTooThin: true });
      if (input.confirmation === 'gone') {
        if (JSON.stringify(thin) !== JSON.stringify(revalidate(input))) {
          overruled.push(`${c.label} -> ${thin.evidence}`);
        }
        continue;
      }
      if (
        input.evidence === 'registry_confirmed' &&
        input.outcome.ok &&
        !input.onAggregator &&
        evidenceRank(thin.evidence) < evidenceRank('registry_confirmed')
      ) {
        unprotected.push(`${c.label} -> ${thin.evidence}`);
      }
    }
    expect(overruled.slice(0, 10)).toEqual([]);
    expect(unprotected.slice(0, 10)).toEqual([]);
  });
});

describe('state machine invariants — the name_and_place re-check', () => {
  /** I15. Only a re-check that read the proof gone may hold a published row back, and only one that read the proof may publish a row that is not. */
  test('I15 — a name_and_place row renders only on a read proof, or on a pass that cannot tell while published', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const { input } = c;
      if (!input.outcome.ok || input.onAggregator || input.looksParked)
        continue;
      const r = revalidate(input);
      if (r.evidence !== 'name_and_place') continue;
      const held =
        input.nameAndPlace === 'gone' ||
        (input.nameAndPlace !== 'holds' && input.status !== 'verified');
      if ((r.status === 'candidate') !== held) {
        violations.push(`${c.label} -> ${r.status}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I16. The re-check moves status alone: the tier, its confidence and the url are what they would be without it. */
  test('I16 — the re-check never moves the tier', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (c.input.nameAndPlace === undefined) continue;
      const r = revalidate(c.input);
      const without = revalidate({ ...c.input, nameAndPlace: undefined });
      if (
        r.evidence !== without.evidence ||
        r.confidence !== without.confidence ||
        r.url !== without.url
      ) {
        violations.push(`${c.label} -> ${r.evidence}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I17. Held then read again lands exactly where it was. */
  test('I17 — a hold then a re-check that reads the proof is a round trip', () => {
    const base = {
      storedUrl: STORED_URL,
      evidence: 'name_and_place' as WebsiteEvidence,
      failureCount: 0,
      attemptedUrl: STORED_URL,
      outcome: { ok: true } as const,
    };
    const held = revalidate({
      ...base,
      status: 'verified',
      nameAndPlace: 'gone',
    });
    expect(held).toMatchObject({ status: 'candidate', confidence: '0.900' });
    const restored = revalidate({
      ...base,
      status: held.status,
      nameAndPlace: 'holds',
    });
    expect(restored).toMatchObject({
      status: 'verified',
      evidence: 'name_and_place',
      confidence: '0.900',
    });
  });
});

describe('state machine invariants — the tiers chosen without a proof', () => {
  /** I18. A holding page, or a page another host served, holds an `assessed` or `reviewed` row back on every pass that reads one, and promotes nothing. */
  test('I18 — a chosen row on a holding page or another host never renders or promotes', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      const { input } = c;
      if (!CHOSEN_EVIDENCE.has(input.evidence) || !input.outcome.ok) continue;
      if (!input.placeholder && !input.servedElsewhere) continue;
      const r = revalidate(input);
      if (r.status === 'verified') violations.push(`${c.label} rendered`);
      if (r.evidence !== input.evidence) {
        violations.push(`${c.label} moved to ${r.evidence}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I19. The two signals move a chosen row's status, and withhold a promotion, and nothing on any other row. */
  test('I19 — the holding-page and other-host signals move only a chosen row', () => {
    const violations: string[] = [];
    for (const c of CASES) {
      if (!c.input.placeholder && !c.input.servedElsewhere) continue;
      const r = revalidate(c.input);
      const without = revalidate({
        ...c.input,
        placeholder: false,
        servedElsewhere: false,
      });
      if (!CHOSEN_EVIDENCE.has(c.input.evidence)) {
        if (JSON.stringify(r) !== JSON.stringify(without)) {
          violations.push(`${c.label} moved`);
        }
        continue;
      }
      if (r.url !== without.url || r.failureCount !== without.failureCount) {
        violations.push(`${c.label} -> ${r.url} f${r.failureCount}`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I20. Held then read again lands exactly where it was. */
  test.each([
    ['assessed', '0.750'],
    ['reviewed', '0.800'],
  ] as const)(
    'I20 — a hold then a pass that finds the site back is a round trip: %s',
    (evidence, confidence) => {
      const base = {
        storedUrl: STORED_URL,
        evidence: evidence as WebsiteEvidence,
        failureCount: 0,
        attemptedUrl: STORED_URL,
        outcome: { ok: true } as const,
      };
      const held = revalidate({
        ...base,
        status: 'verified',
        placeholder: true,
      });
      expect(held).toMatchObject({ status: 'candidate', confidence });
      const restored = revalidate({ ...base, status: held.status });
      expect(restored).toMatchObject({
        status: 'verified',
        evidence,
        confidence,
      });
    },
  );
});

describe('state machine invariants — a site that answers with a challenge', () => {
  type Unread = {
    label: string;
    input: RevalidateInput & {
      outcome: Extract<RevalidateInput['outcome'], { ok: false }>;
    };
  };

  /** The tiers a challenge may leave standing, spelled out: a tier added to the ladder fails here until someone decides whether it stands. */
  const STANDING: WebsiteEvidence[] = [
    'assessed',
    'reviewed',
    'postcode_on_page',
    'name_and_place',
    'registry_confirmed',
    'crn_on_page',
    'manual',
  ];

  /** The tiers whose site was chosen with no proof, spelled out apart from the code. */
  const CHOSEN: WebsiteEvidence[] = ['assessed', 'reviewed'];

  /** Statuses a challenge is sent with, spelled out apart from the code. */
  const CHALLENGE_STATUSES = [401, 403, 429, 503];
  const OWN_PROOF = `${STORED_URL}/terms`;

  /** Every stored state met by a reply that is not the page: a challenge or not, each age of proof, each kind of proof page, checked where it is or not, on a scheduled pass and on an operator's. */
  function* unreadCases(): Generator<Unread> {
    const ages = [null, -1, 0, 60, PROOF_STANDS_DAYS, PROOF_STANDS_DAYS + 1];
    const replies: Unread['input']['outcome'][] = [
      { ok: false, reason: 'http_error', status: 403, challenged: true },
      { ok: false, reason: 'http_error', status: 429, challenged: true },
      { ok: false, reason: 'http_error', status: 503, challenged: true },
      { ok: false, reason: 'http_error', status: 401, challenged: true },
      { ok: false, reason: 'http_error', status: 404, challenged: true },
      { ok: false, reason: 'http_error', status: 500, challenged: true },
      { ok: false, reason: 'http_error', challenged: true },
      { ok: false, reason: 'http_error', status: 403, challenged: false },
      { ok: false, reason: 'http_error', status: 403 },
      { ok: false, reason: 'timeout', challenged: true },
      { ok: false, reason: 'blocked_by_robots', challenged: true },
    ];
    const proofPages = [OWN_PROOF, null, 'https://elsewhere.example/terms'];
    for (const status of STATUSES) {
      for (const evidence of EVIDENCES) {
        for (const failureCount of [0, 1, 2]) {
          for (const outcome of replies) {
            for (const verifiedDaysAgo of ages) {
              for (const relistChallenged of [false, true]) {
                for (const proofPage of proofPages) {
                  for (const everChecked of [false, true]) {
                    yield {
                      label: `${status}/${evidence}/f${failureCount} + ${outcome.reason}/${outcome.status ?? '-'}/challenged:${outcome.challenged ?? '-'} + proof:${verifiedDaysAgo ?? '-'} at ${proofPage ?? '-'} + checked:${everChecked} + relist:${relistChallenged}`,
                      input: {
                        storedUrl: STORED_URL,
                        evidence,
                        status,
                        failureCount,
                        attemptedUrl: STORED_URL,
                        outcome,
                        verifiedDaysAgo,
                        relistChallenged,
                        proofPage,
                        everChecked,
                      },
                    };
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  const UNREAD = [...unreadCases()];

  /** A site chosen with no proof that holds no proof page, checked at the address it holds by a pass, none having taken it off since. */
  const chosenAndChecked = ({ input }: Unread): boolean =>
    input.proofPage === null &&
    CHOSEN.includes(input.evidence) &&
    input.everChecked === true &&
    input.status !== 'unreachable' &&
    input.status !== 'dead';

  /** The rule, written out apart from the code under test: a challenge, a tier that stands, a proof read on the listed site or a chosen site checked there, within the limit, and a row listed or asked back. */
  const mayStand = (c: Unread): boolean => {
    const { input } = c;
    const days = input.verifiedDaysAgo;
    const proofStands =
      input.outcome.reason === 'http_error' &&
      input.outcome.challenged === true &&
      input.outcome.status !== undefined &&
      CHALLENGE_STATUSES.includes(input.outcome.status) &&
      (input.proofPage === OWN_PROOF || chosenAndChecked(c)) &&
      STANDING.includes(input.evidence) &&
      typeof days === 'number' &&
      days >= 0 &&
      days <= PROOF_STANDS_DAYS;
    const takenOff = input.status === 'unreachable' || input.status === 'dead';
    // A `name_and_place` row is kept while listed and never put back.
    const askedBack =
      takenOff &&
      input.relistChallenged === true &&
      input.evidence !== 'name_and_place';
    return proofStands && (input.status === 'verified' || askedBack);
  };

  test('the enumeration is actually exercising the space', () => {
    expect(UNREAD.length).toBeGreaterThan(5000);
    expect(UNREAD.filter(mayStand).length).toBeGreaterThan(100);
    // Rows that stand with no proof page are among them.
    expect(
      UNREAD.filter((c) => c.input.proofPage === null && mayStand(c)).length,
    ).toBeGreaterThan(50);
    // Every tier is placed: one that stands, or one a challenge never keeps.
    expect(STANDING.every((tier) => EVIDENCES.includes(tier))).toBe(true);
    expect(CHOSEN.every((tier) => STANDING.includes(tier))).toBe(true);
    expect([...CHOSEN_EVIDENCE].sort()).toEqual([...CHOSEN].sort());
  });

  /** I26. The only unread pass that may stamp a row as listed: a challenge, on a proof that stands, of a row listed or asked back. */
  test('I26 — an unread pass stamps a row as listed exactly when the rule lets it stand', () => {
    const violations: string[] = [];
    for (const c of UNREAD) {
      const r = revalidate(c.input);
      const listed = r.status === 'verified' && r.checkedAt;
      if (listed !== mayStand(c)) violations.push(c.label);
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I26c. Off the rule, a row stays listed through an unread pass only as any row does through its first failed read: unstamped (I1b, I31). */
  test('I26c — off the rule, a challenge leaves a row listed only as a first failed read does', () => {
    const violations: string[] = [];
    for (const c of UNREAD) {
      if (mayStand(c)) continue;
      const r = revalidate(c.input);
      const leftListed = r.status === 'verified' && !r.checkedAt;
      const first = c.input.status === 'verified' && c.input.failureCount === 0;
      if (leftListed !== first) violations.push(c.label);
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** The predicate and the written-out rule agree on which proofs stand. */
  test('I26b — standsOnEarlierProof is the rule, for every row and reply', () => {
    const violations: string[] = [];
    for (const c of UNREAD) {
      const listedOrAskedBack = { ...c.input, status: 'verified' as const };
      if (
        standsOnEarlierProof(
          {
            url: c.input.storedUrl,
            evidence: c.input.evidence,
            evidenceUrl: c.input.proofPage ?? null,
            everChecked: c.input.everChecked,
            verifiedDaysAgo: c.input.verifiedDaysAgo,
          },
          c.input.outcome,
        ) !== mayStand({ label: c.label, input: listedOrAskedBack })
      ) {
        violations.push(c.label);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I27. Nothing was read, so nothing is stamped or moved: the days a proof stands on can only run down. */
  test('I27 — an unread pass never stamps a proof, raises a tier or moves the address', () => {
    const violations: string[] = [];
    for (const c of UNREAD) {
      const r = revalidate(c.input);
      const merged = mergeRevalidation(
        {
          url: STORED_URL,
          evidence: c.input.evidence,
          evidenceUrl: `${STORED_URL}/terms`,
          confidence: evidenceConfidence(c.input.evidence).toFixed(3),
        },
        r,
      );
      if (
        r.verified ||
        r.live ||
        merged.bumpVerifiedAt ||
        merged.clearVerifiedAt ||
        merged.evidence !== c.input.evidence ||
        merged.url !== STORED_URL ||
        merged.evidenceUrl !== `${STORED_URL}/terms`
      ) {
        violations.push(c.label);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I28. Kept or put back, a row is the stored row with its failures cleared: its site answered, so no earlier failed read stands against it. */
  test('I28 — a row left standing is the stored row, its failures cleared', () => {
    const violations: string[] = [];
    for (const c of UNREAD.filter(mayStand)) {
      const r = revalidate(c.input);
      const kept = c.input.status === 'verified';
      if (
        r.failureCount !== 0 ||
        !r.checkedAt ||
        r.earlierProof !== (kept ? 'kept' : 'relisted') ||
        r.confidence !== evidenceConfidence(c.input.evidence).toFixed(3)
      ) {
        violations.push(c.label);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I34b. Through a challenge too, a row waits on a second read exactly when the pass left it unstamped: one left standing does not wait. */
  test('I34b — a challenge leaves a row waiting on a second read exactly when it leaves it unstamped', () => {
    const violations: string[] = [];
    for (const c of UNREAD) {
      const r = revalidate(c.input);
      const waits = awaitsSecondRead({
        status: r.status,
        failureCount: r.failureCount,
      });
      if (waits === r.checkedAt) violations.push(c.label);
      if (awaitsSecondRead(c.input) && waits) {
        violations.push(`${c.label}: left waiting a second time`);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I29. Off the rule a challenge is a refusal like any other: the same verdict, and so toward dead (I2). */
  test('I29 — where the rule does not apply, a challenge decides as the same refusal without one', () => {
    const violations: string[] = [];
    for (const c of UNREAD) {
      if (mayStand(c)) continue;
      const r = revalidate(c.input);
      const bare = revalidate({
        ...c.input,
        outcome: { ...c.input.outcome, challenged: false },
      });
      const progressed =
        r.failureCount > c.input.failureCount || r.status === 'dead';
      if (
        !progressed ||
        r.earlierProof !== undefined ||
        r.status !== bare.status ||
        r.failureCount !== bare.failureCount ||
        r.checkedAt !== bare.checkedAt ||
        r.evidence !== bare.evidence
      ) {
        violations.push(c.label);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  /** I30. The date a proof stands on says the last read of the site verified the row: stamped by that read, cleared by a read that did not, never moved by a pass that read nothing. */
  test('I30 — the proof date is stamped by a read that verifies, cleared by a read that does not, and left alone unread', () => {
    const violations: string[] = [];
    for (const c of [...CASES, ...UNREAD]) {
      const r = revalidate(c.input);
      const merged = mergeRevalidation(
        {
          url: STORED_URL,
          evidence: c.input.evidence,
          evidenceUrl: null,
          confidence: null,
        },
        r,
      );
      const { bumpVerifiedAt: stamped, clearVerifiedAt: cleared } = merged;
      const verified = r.status === 'verified';
      // A failed read that is live all the same is the owner's row, read on its proof page.
      const read = c.input.outcome.ok || r.live;
      const right = read
        ? stamped === verified && cleared === !verified
        : !stamped && !cleared;
      if (!right) violations.push(c.label);
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });
});
