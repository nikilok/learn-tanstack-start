import { describe, expect, test } from 'bun:test';

import type { RevalidateInput } from './revalidate.ts';
import {
  DEAD_AFTER_FAILURES,
  HIDE_AFTER_FAILURES,
  mergeRevalidation,
  PROOF_STANDS_DAYS,
  proofPageToAsk,
  revalidate,
  standsOnEarlierProof,
} from './revalidate.ts';

const input = (over: Partial<RevalidateInput> = {}): RevalidateInput => ({
  storedUrl: 'https://www.example.co.uk',
  evidence: 'registry',
  status: 'verified',
  failureCount: 0,
  attemptedUrl: 'https://www.example.co.uk',
  outcome: { ok: true },
  ...over,
});

describe('revalidate — live pages', () => {
  test('stamps checked_at, which is what makes a row renderable at all', () => {
    const r = revalidate(input());
    expect(r.checkedAt).toBe(true);
    expect(r.status).toBe('verified');
    expect(r.failureCount).toBe(0);
  });

  test('promotes to crn_on_page when the number is on the site', () => {
    const r = revalidate(
      input({ crnFoundAt: 'https://www.example.co.uk/terms' }),
    );
    expect(r.evidence).toBe('crn_on_page');
    expect(r.evidenceUrl).toBe('https://www.example.co.uk/terms');
    expect(r.confidence).toBe('0.990');
  });

  test('does not demote a registry row to the weaker postcode tier', () => {
    // postcode_on_page (3) is below registry (4); finding it is corroboration,
    // not a downgrade.
    const r = revalidate(
      input({ postcodeFoundAt: 'https://www.example.co.uk/contact' }),
    );
    expect(r.evidence).toBe('registry');
  });

  test('promotes a candidate row when the postcode is found', () => {
    const r = revalidate(
      input({
        evidence: 'domain_similarity',
        status: 'candidate',
        postcodeFoundAt: 'https://www.example.co.uk',
      }),
    );
    expect(r.evidence).toBe('postcode_on_page');
    expect(r.status).toBe('verified');
  });

  test('prefers the number over the postcode when both are present', () => {
    const r = revalidate(
      input({
        crnFoundAt: 'https://www.example.co.uk',
        postcodeFoundAt: 'https://www.example.co.uk',
      }),
    );
    expect(r.evidence).toBe('crn_on_page');
  });

  test('adopts the variant that answered when the stored url did not', () => {
    // ~8% of rows are live only on a host or scheme variant; leaving the stored
    // url in place would keep a link that does not work.
    const r = revalidate(input({ attemptedUrl: 'https://example.co.uk' }));
    expect(r.url).toBe('https://example.co.uk');
    expect(r.note).toContain('adopted');
  });

  test('leaves a working url alone rather than churning it', () => {
    const r = revalidate(input());
    expect(r.url).toBe('https://www.example.co.uk');
    expect(r.note).not.toContain('adopted');
  });

  test('revives a row that was dead and now answers', () => {
    const r = revalidate(input({ status: 'dead', failureCount: 3 }));
    expect(r.status).toBe('verified');
    expect(r.failureCount).toBe(0);
  });

  test('never promotes above a manual owner decision', () => {
    const r = revalidate(
      input({ evidence: 'manual', crnFoundAt: 'https://www.example.co.uk' }),
    );
    expect(r.evidence).toBe('manual');
  });
});

describe('revalidate — failures', () => {
  test('one failure leaves a row as it was, counted and not stamped as checked', () => {
    // December 2026: of 1,150 rows one failed read had taken off, 708 answered a second read.
    // A timeout looks identical to a dead domain at the moment it happens, so
    // the row keeps the status an earlier pass gave it. Nothing was read, so
    // nothing is stamped: the row stays oldest and the next pass reads it first.
    const r = revalidate(input({ outcome: { ok: false, reason: 'timeout' } }));
    expect(r).toMatchObject({
      status: 'verified',
      evidence: 'registry',
      failureCount: 1,
      checkedAt: false,
      verified: false,
      live: false,
    });
    expect(r.note).toContain('left as it was');
  });

  test('a second failure in a row takes it off, stamped', () => {
    // Stamped as `verified` it would render on a read that never happened.
    const r = revalidate(
      input({
        failureCount: HIDE_AFTER_FAILURES - 1,
        outcome: { ok: false, reason: 'timeout' },
      }),
    );
    expect(r).toMatchObject({
      status: 'unreachable',
      failureCount: HIDE_AFTER_FAILURES,
      checkedAt: true,
      verified: false,
      live: false,
    });
  });

  test('every status an earlier pass left is kept through one failure, and only one', () => {
    for (const status of [
      'verified',
      'candidate',
      'pending',
      'none',
    ] as const) {
      const outcome = { ok: false, reason: 'timeout' } as const;
      const first = revalidate(input({ status, outcome }));
      expect(first, status).toMatchObject({ status, checkedAt: false });
      const second = revalidate(
        input({ status, failureCount: first.failureCount, outcome }),
      );
      expect(second, status).toMatchObject({
        status: 'unreachable',
        checkedAt: true,
      });
    }
  });

  test('a row already taken off is never left as it was: its failures stay stamped', () => {
    const outcome = { ok: false, reason: 'timeout' } as const;
    // The count of a row an earlier rule took off at its first failure.
    expect(
      revalidate(input({ status: 'unreachable', failureCount: 1, outcome })),
    ).toMatchObject({
      status: 'unreachable',
      failureCount: 2,
      checkedAt: true,
    });
    expect(
      revalidate(input({ status: 'unreachable', failureCount: 2, outcome })),
    ).toMatchObject({ status: 'dead', failureCount: 3, checkedAt: true });
    // Nor does a failed read ever call a dead row anything else.
    for (const failureCount of [0, 1, 2, 7]) {
      expect(
        revalidate(input({ status: 'dead', failureCount, outcome })),
      ).toMatchObject({ status: 'dead', checkedAt: true });
    }
  });

  test('a read that answers clears a failure counted against a listed row', () => {
    const r = revalidate(input({ failureCount: 1 }));
    expect(r).toMatchObject({
      status: 'verified',
      failureCount: 0,
      checkedAt: true,
    });
  });

  test('an unreachable row returns to verified as soon as it answers', () => {
    const r = revalidate(input({ status: 'unreachable', failureCount: 1 }));
    expect(r.status).toBe('verified');
    expect(r.failureCount).toBe(0);
  });

  test('consecutive failures do', () => {
    const r = revalidate(
      input({
        failureCount: DEAD_AFTER_FAILURES - 1,
        outcome: { ok: false, reason: 'dns_or_refused' },
      }),
    );
    expect(r.status).toBe('dead');
    expect(r.failureCount).toBe(DEAD_AFTER_FAILURES);
  });

  test('a dead row keeps its identity evidence, it is not re-judged', () => {
    const r = revalidate(
      input({
        evidence: 'crn_on_page',
        failureCount: DEAD_AFTER_FAILURES - 1,
        outcome: { ok: false, reason: 'dns_or_refused' },
      }),
    );
    expect(r.status).toBe('dead');
    expect(r.evidence).toBe('crn_on_page');
  });

  test('a manual row goes dead without losing its tier', () => {
    const r = revalidate(
      input({
        evidence: 'manual',
        failureCount: DEAD_AFTER_FAILURES - 1,
        outcome: { ok: false, reason: 'dns_or_refused' },
      }),
    );
    expect(r.status).toBe('dead');
    expect(r.evidence).toBe('manual');
  });

  test('a failed pass never rewrites the url', () => {
    const r = revalidate(
      input({
        attemptedUrl: 'http://example.co.uk',
        outcome: { ok: false, reason: 'dns_or_refused' },
      }),
    );
    expect(r.url).toBe('https://www.example.co.uk');
  });
});

describe('revalidate — hosts that answered but were not read', () => {
  // These replace an earlier suite that asserted the opposite. That suite was
  // pinning a defect: it exempted robots bans, 403s and unreadable bodies from
  // the failure path entirely, which let a URL nobody had ever fetched satisfy
  // the render gate AND made a permanently-refusing host immortal. The
  // exemption was wrong on the architecture's own terms — `verified` plus a
  // stamped checked_at asserts "we fetched this and it answered", and none of
  // these did.
  const unread = [
    {
      label: 'robots ban',
      outcome: { ok: false as const, reason: 'blocked_by_robots' as const },
    },
    {
      label: '403 bot management',
      outcome: {
        ok: false as const,
        reason: 'http_error' as const,
        status: 403,
      },
    },
    {
      label: '429 rate limited',
      outcome: {
        ok: false as const,
        reason: 'http_error' as const,
        status: 429,
      },
    },
    {
      label: '503 origin down',
      outcome: {
        ok: false as const,
        reason: 'http_error' as const,
        status: 503,
      },
    },
    {
      label: 'non-HTML body',
      outcome: { ok: false as const, reason: 'not_html' as const },
    },
  ];

  test('none of them is stamped as read, because none of them read the url', () => {
    for (const u of unread) {
      // A row never read stays unstamped, so it cannot render.
      const first = revalidate(input({ outcome: u.outcome }));
      expect(first.checkedAt, u.label).toBe(false);
      expect(first.verified, u.label).toBe(false);
      // The pass that stamps it takes it off.
      const second = revalidate(input({ failureCount: 1, outcome: u.outcome }));
      expect(second.checkedAt, u.label).toBe(true);
      expect(second.status, u.label).not.toBe('verified');
      expect(second.verified, u.label).toBe(false);
    }
  });

  test('all of them progress toward dead, so nothing is immortal', () => {
    for (const u of unread) {
      const first = revalidate(input({ outcome: u.outcome }));
      expect(first.failureCount, u.label).toBe(1);
      const second = revalidate(input({ failureCount: 1, outcome: u.outcome }));
      expect(second, u.label).toMatchObject({
        status: 'unreachable',
        failureCount: 2,
      });
      const third = revalidate(
        input({
          status: second.status,
          failureCount: second.failureCount,
          outcome: u.outcome,
        }),
      );
      expect(third.status, u.label).toBe('dead');
    }
  });

  test('the note still distinguishes a refusal from a dead domain', () => {
    // The operator needs to tell bot management from a domain that has gone,
    // even though both end at the same verdict.
    const refused = revalidate(
      input({ outcome: { ok: false, reason: 'http_error', status: 403 } }),
    );
    expect(refused.note).toContain('host answered');
    const gone = revalidate(
      input({ outcome: { ok: false, reason: 'dns_or_refused' } }),
    );
    expect(gone.note).not.toContain('host answered');
  });

  test('a 404 is not dressed up as an answer', () => {
    // The page is genuinely gone, which for a stored franchise path is exactly
    // the broken link the sweep exists to find.
    const outcome = { ok: false, reason: 'http_error', status: 404 } as const;
    const first = revalidate(input({ outcome }));
    expect(first).toMatchObject({ live: false, failureCount: 1 });
    expect(revalidate(input({ failureCount: 1, outcome })).status).toBe(
      'unreachable',
    );
  });

  test('any of them recovers the moment a real fetch succeeds', () => {
    const r = revalidate(input({ status: 'unreachable', failureCount: 1 }));
    expect(r.status).toBe('verified');
    expect(r.failureCount).toBe(0);
  });
});

describe('postcode confirmation — the one revocable rung', () => {
  const live = (over: Partial<Parameters<typeof revalidate>[0]> = {}) =>
    revalidate({
      storedUrl: 'https://www.brendoncare.org.uk',
      evidence: 'registry',
      status: 'verified',
      failureCount: 0,
      attemptedUrl: 'https://www.brendoncare.org.uk',
      outcome: { ok: true },
      ...over,
    });

  test('promotes a registry row whose page shows its registered address', () => {
    const result = live({ postcodeConfirms: true });
    expect(result.evidence).toBe('registry_confirmed');
    expect(result.status).toBe('verified');
    expect(Number(result.confidence)).toBeGreaterThan(0.95);
  });

  test('WITHDRAWS the confirmation when the address disappears', () => {
    // The decay this tier exists for: the site is rebuilt, the domain changes
    // hands, or the company moves. Upgrade-only applies to discovery —
    // revalidation is allowed to move a row down, and a latched rung here
    // would keep publishing the link.
    const result = live({
      evidence: 'registry_confirmed',
      postcodeConfirms: false,
    });
    expect(result.evidence).toBe('registry');
    expect(result.note).toContain('no longer on the site');
  });

  test('re-confirms without churn when the address is still there', () => {
    expect(
      live({ evidence: 'registry_confirmed', postcodeConfirms: true }).evidence,
    ).toBe('registry_confirmed');
  });

  test('never touches a registered number found on the page', () => {
    // crn_on_page outranks it, and a missing address must not undo it.
    expect(
      live({ evidence: 'crn_on_page', postcodeConfirms: false }).evidence,
    ).toBe('crn_on_page');
  });

  test('never overturns an owner decision', () => {
    expect(live({ evidence: 'manual', postcodeConfirms: false }).evidence).toBe(
      'manual',
    );
    expect(live({ evidence: 'manual', postcodeConfirms: true }).evidence).toBe(
      'manual',
    );
  });

  test('does not promote a tier the rule was never measured on', () => {
    // Measured only against registry rows, where the address confirms a claim
    // an exact company-number join already made. Standing alone it is weaker.
    expect(
      live({ evidence: 'registry_unconfirmed', postcodeConfirms: true })
        .evidence,
    ).toBe('registry_unconfirmed');
  });
});

describe('parked pages (heuristic) and directory hosts (certain)', () => {
  const live = (over: Partial<Parameters<typeof revalidate>[0]> = {}) =>
    revalidate({
      storedUrl: 'https://www.pinnaclecarehome.com',
      evidence: 'registry',
      status: 'verified',
      failureCount: 0,
      attemptedUrl: 'https://www.pinnaclecarehome.com',
      outcome: { ok: true },
      ...over,
    });

  test('holds a row back from rendering without calling it dead', () => {
    // A holding page answers 200, so liveness cannot see it. It is an identity
    // failure, not a liveness one — the row keeps its evidence and its failure
    // count, and simply stops rendering.
    const result = live({ looksParked: true });
    expect(result.status).toBe('candidate');
    expect(result.evidence).toBe('registry');
    expect(result.live).toBe(true);
    expect(result.failureCount).toBe(0);
  });

  test('restores the row on its own once a real site appears', () => {
    expect(live({ looksParked: false }).status).toBe('verified');
  });

  test('holds back even a corroborated row', () => {
    // Pinnacle Care Homes Limited -> pinnaclecarehome.com, a "Coming Soon"
    // page on the company's own domain: the name matches, and there is still
    // nothing worth linking to.
    expect(live({ postcodeConfirms: true, looksParked: true }).status).toBe(
      'candidate',
    );
  });
});

describe('a confirmed row that now lands on a directory', () => {
  test('loses its confirmation, not just its rendering', () => {
    // Holding it at `candidate` while leaving evidence at registry_confirmed
    // keeps a claim the page no longer supports, and pins confidence at 0.970
    // so the registry can never replace the URL.
    const result = revalidate({
      storedUrl: 'https://www.carehome.co.uk/carehome.cfm/id/1',
      evidence: 'registry_confirmed',
      status: 'verified',
      failureCount: 0,
      attemptedUrl: 'https://www.carehome.co.uk/carehome.cfm/id/1',
      outcome: { ok: true },
      onAggregator: true,
    });
    expect(result.evidence).toBe('registry');
    expect(result.confidence).toBe('0.950');
    expect(result.status).toBe('candidate');
  });
});

describe('a thin page never withdraws a confirmation', () => {
  const live = (over: Partial<Parameters<typeof revalidate>[0]> = {}) =>
    revalidate({
      storedUrl: 'https://www.example.co.uk',
      evidence: 'registry_confirmed',
      status: 'verified',
      failureCount: 0,
      attemptedUrl: 'https://www.example.co.uk',
      outcome: { ok: true },
      ...over,
    });

  test('a cookie wall or JS shell leaves the rung alone', () => {
    // Absence of the address on a page that carried almost no text is not
    // evidence the site stopped publishing it. Without this, one interstitial
    // unpublishes the link and the next clean pass restores it — a company
    // website that flickers on and off across nightly sweeps.
    expect(live({ postcodeConfirms: false, pageTooThin: true }).evidence).toBe(
      'registry_confirmed',
    );
  });

  test('a real page with no address still withdraws', () => {
    expect(live({ postcodeConfirms: false, pageTooThin: false }).evidence).toBe(
      'registry',
    );
  });

  test('a thin page does not block a confirmation either way', () => {
    // Finding the address is positive evidence whatever the page length.
    expect(
      live({ evidence: 'registry', postcodeConfirms: true, pageTooThin: true })
        .evidence,
    ).toBe('registry_confirmed');
  });
});

describe('a confirmation found beyond the homepage is re-read, not assumed', () => {
  const confirmed = (over: Partial<Parameters<typeof revalidate>[0]> = {}) =>
    revalidate({
      storedUrl: 'https://www.brendoncare.org.uk',
      evidence: 'registry_confirmed',
      status: 'verified',
      failureCount: 0,
      attemptedUrl: 'https://www.brendoncare.org.uk',
      outcome: { ok: true },
      postcodeConfirms: false,
      ...over,
    });

  test('still on its page: the rung stays, with the page it was read on', () => {
    const result = confirmed({
      confirmation: 'holds',
      confirmationAt: 'https://www.brendoncare.org.uk/contact',
    });
    expect(result.evidence).toBe('registry_confirmed');
    expect(result.status).toBe('verified');
    expect(result.evidenceUrl).toBe('https://www.brendoncare.org.uk/contact');
    expect(result.confidence).toBe('0.970');
  });

  test('gone from every page read: withdrawn, as a homepage address is', () => {
    const result = confirmed({ confirmation: 'gone' });
    expect(result.evidence).toBe('registry');
    expect(result.confidence).toBe('0.950');
    expect(result.note).toContain('confirmation withdrawn');
  });

  test('not read this pass: nothing is withdrawn on a page that would not load', () => {
    const result = confirmed({ confirmation: 'unknown' });
    expect(result.evidence).toBe('registry_confirmed');
    expect(result.status).toBe('verified');
    // No proof read, so no proof page to record: the stored one is the merge's to keep.
    expect(result.evidenceUrl).toBeNull();
  });

  test('a thin homepage withholds a withdrawal only while the site went unread', () => {
    // The plain fetch got a script shell; the re-check read the site in a browser.
    const gone = confirmed({ pageTooThin: true, confirmation: 'gone' });
    expect(gone.evidence).toBe('registry');
    expect(gone.confidence).toBe('0.950');
    expect(gone.note).toContain(
      'nothing on the site confirms the register any more',
    );
    expect(
      confirmed({ pageTooThin: true, confirmation: 'unknown' }).evidence,
    ).toBe('registry_confirmed');
    // No re-check at all: the thin page alone says nothing.
    expect(confirmed({ pageTooThin: true }).evidence).toBe(
      'registry_confirmed',
    );
  });

  test('the homepage address still wins, and keeps its own proof page', () => {
    const result = confirmed({
      postcodeConfirms: true,
      postcodeFoundAt: 'https://www.brendoncare.org.uk',
      confirmation: 'gone',
    });
    expect(result.evidence).toBe('registry_confirmed');
    expect(result.evidenceUrl).toBe('https://www.brendoncare.org.uk');
  });

  test('a number found this pass still outranks it', () => {
    const result = confirmed({
      crnFoundAt: 'https://www.brendoncare.org.uk/terms',
      confirmation: 'holds',
    });
    expect(result.evidence).toBe('crn_on_page');
  });

  test('a directory or a failed fetch reads no confirmation at all', () => {
    expect(
      confirmed({ confirmation: 'holds', onAggregator: true }).evidence,
    ).toBe('registry');
    const failed = confirmed({
      confirmation: 'holds',
      outcome: { ok: false, reason: 'timeout' },
    });
    expect(failed).toMatchObject({ live: false, failureCount: 1 });
    expect(failed.evidence).toBe('registry_confirmed');
  });

  test('it confirms the two registry rungs and nothing else', () => {
    expect(
      confirmed({ evidence: 'registry', confirmation: 'holds' }).evidence,
    ).toBe('registry_confirmed');
    for (const evidence of [
      'registry_unconfirmed',
      'postcode_on_page',
      'name_and_place',
      'assessed',
      'reviewed',
    ] as const) {
      expect(confirmed({ evidence, confirmation: 'holds' }).evidence).toBe(
        evidence,
      );
    }
  });
});

describe('a name_and_place row is held while its proof is gone, never demoted', () => {
  const live = (over: Partial<RevalidateInput> = {}) =>
    revalidate(input({ evidence: 'name_and_place', ...over }));

  test('a re-check that found the name or place gone holds it back, tier kept', () => {
    const result = live({ nameAndPlace: 'gone' });
    expect(result.status).toBe('candidate');
    expect(result.evidence).toBe('name_and_place');
    expect(result.confidence).toBe('0.900');
  });

  test('one that could not read the proof keeps a published row published, and nothing else', () => {
    expect(live({ nameAndPlace: 'unknown' }).status).toBe('verified');
    for (const status of ['candidate', 'unreachable', 'dead'] as const) {
      expect(live({ nameAndPlace: 'unknown', status }).status).toBe(
        'candidate',
      );
    }
  });

  test('a held row failed fetches interrupted is not published by a pass that cannot read its proof', () => {
    // Held, then one timeout leaves the hold and a second overwrites it with `unreachable`.
    const held = live({ nameAndPlace: 'gone' });
    const outcome = { ok: false, reason: 'timeout' } as const;
    const once = revalidate(
      input({ evidence: 'name_and_place', status: held.status, outcome }),
    );
    expect(once.status).toBe('candidate');
    const twice = revalidate(
      input({
        evidence: 'name_and_place',
        status: once.status,
        failureCount: once.failureCount,
        outcome,
      }),
    );
    expect(twice.status).toBe('unreachable');
    for (const failed of [once, twice]) {
      expect(
        live({ nameAndPlace: 'unknown', status: failed.status }).status,
      ).toBe('candidate');
      expect(
        live({ nameAndPlace: 'holds', status: failed.status }).status,
      ).toBe('verified');
    }
  });

  test('holding, it keeps the page the proof was read on', () => {
    const at = 'https://www.example.co.uk/about-us';
    expect(
      live({ nameAndPlace: 'holds', nameAndPlaceAt: at }).evidenceUrl,
    ).toBe(at);
    expect(live({ nameAndPlace: 'gone' }).evidenceUrl).toBeNull();
  });

  test('the proof read again restores it', () => {
    expect(live({ nameAndPlace: 'holds', status: 'candidate' }).status).toBe(
      'verified',
    );
  });

  test('a postcode on the page moves neither its tier nor its proof page', () => {
    const result = live({
      postcodeFoundAt: 'https://www.example.co.uk/contact',
      nameAndPlace: 'holds',
    });
    expect(result.evidence).toBe('name_and_place');
    expect(result.evidenceUrl).toBeNull();
  });

  test('its number on the site promotes it', () => {
    expect(
      live({
        crnFoundAt: 'https://www.example.co.uk/terms',
        nameAndPlace: 'gone',
      }),
    ).toMatchObject({ evidence: 'crn_on_page', status: 'verified' });
  });

  test('the re-check means nothing to any other tier', () => {
    expect(
      revalidate(input({ evidence: 'postcode_on_page', nameAndPlace: 'gone' }))
        .status,
    ).toBe('verified');
  });
});

describe('an assessed row is held on a holding page, never demoted', () => {
  test('a closed or maintenance page holds it back with its tier kept', () => {
    const r = revalidate(input({ evidence: 'assessed', placeholder: true }));
    expect(r.status).toBe('candidate');
    expect(r.evidence).toBe('assessed');
    expect(r.confidence).toBe('0.750');
    expect(r.note).toContain('holding page');
  });

  test('a live page with no holding language publishes it', () => {
    const r = revalidate(input({ evidence: 'assessed' }));
    expect(r.status).toBe('verified');
    expect(r.verified).toBe(true);
  });

  test('the holding-page signal holds no other tier', () => {
    for (const evidence of ['postcode_on_page', 'name_and_place'] as const) {
      expect(revalidate(input({ evidence, placeholder: true })).status).toBe(
        'verified',
      );
    }
  });

  test('a number or a postcode found later promotes it, as any proof does', () => {
    expect(
      revalidate(
        input({
          evidence: 'assessed',
          crnFoundAt: 'https://www.example.co.uk/terms',
        }),
      ).evidence,
    ).toBe('crn_on_page');
    expect(
      revalidate(
        input({
          evidence: 'assessed',
          postcodeFoundAt: 'https://www.example.co.uk/contact',
        }),
      ).evidence,
    ).toBe('postcode_on_page');
  });
});

describe('an assessed row promotes nothing while its page shows nothing to link to', () => {
  test('a holding notice that still shows the number or the postcode holds the row, unpromoted', () => {
    // A promoted row is no longer read as assessed, so a hold that let the
    // promotion through would publish the holding page from the next pass on.
    for (const proof of [
      { crnFoundAt: 'https://www.example.co.uk/' },
      { postcodeFoundAt: 'https://www.example.co.uk/', postcodeConfirms: true },
    ]) {
      const r = revalidate(
        input({ evidence: 'assessed', placeholder: true, ...proof }),
      );
      expect(r).toMatchObject({ status: 'candidate', evidence: 'assessed' });
      expect(r.confidence).toBe('0.750');
    }
  });

  test('a page another host served holds it the same way', () => {
    const r = revalidate(
      input({
        evidence: 'assessed',
        servedElsewhere: true,
        crnFoundAt: 'https://www.example.co.uk/terms',
      }),
    );
    expect(r).toMatchObject({ status: 'candidate', evidence: 'assessed' });
  });

  test('once the site is back, the proof it shows promotes the row as usual', () => {
    expect(
      revalidate(
        input({
          evidence: 'assessed',
          crnFoundAt: 'https://www.example.co.uk/',
        }),
      ),
    ).toMatchObject({ status: 'verified', evidence: 'crn_on_page' });
  });
});

describe('a reviewed row is swept as an assessed one is', () => {
  test('a live page publishes it, with its tier and confidence kept', () => {
    const r = revalidate(input({ evidence: 'reviewed' }));
    expect(r).toMatchObject({
      status: 'verified',
      evidence: 'reviewed',
      confidence: '0.800',
      verified: true,
    });
  });

  test('a holding page holds it back, never demoted', () => {
    const r = revalidate(input({ evidence: 'reviewed', placeholder: true }));
    expect(r).toMatchObject({
      status: 'candidate',
      evidence: 'reviewed',
      confidence: '0.800',
      verified: false,
    });
    expect(r.note).toContain('holding page');
  });

  test('a page another host served holds it back', () => {
    const r = revalidate(
      input({ evidence: 'reviewed', servedElsewhere: true }),
    );
    expect(r).toMatchObject({ status: 'candidate', evidence: 'reviewed' });
    expect(r.note).toContain('names no company');
  });

  test('a held page promotes nothing, whatever proof it shows', () => {
    for (const held of [{ placeholder: true }, { servedElsewhere: true }]) {
      for (const proof of [
        { crnFoundAt: 'https://www.example.co.uk/' },
        {
          postcodeFoundAt: 'https://www.example.co.uk/',
          postcodeConfirms: true,
        },
      ]) {
        const r = revalidate(
          input({ evidence: 'reviewed', ...held, ...proof }),
        );
        expect(r).toMatchObject({ status: 'candidate', evidence: 'reviewed' });
        expect(r.confidence).toBe('0.800');
      }
    }
  });

  test('a number or a postcode found on a live site promotes it', () => {
    expect(
      revalidate(
        input({
          evidence: 'reviewed',
          crnFoundAt: 'https://www.example.co.uk/terms',
        }),
      ),
    ).toMatchObject({ status: 'verified', evidence: 'crn_on_page' });
    expect(
      revalidate(
        input({
          evidence: 'reviewed',
          postcodeFoundAt: 'https://www.example.co.uk/contact',
        }),
      ),
    ).toMatchObject({ status: 'verified', evidence: 'postcode_on_page' });
  });

  test('a directory or a parked page holds it back, as it does any row', () => {
    for (const shape of [{ onAggregator: true }, { looksParked: true }]) {
      expect(
        revalidate(input({ evidence: 'reviewed', ...shape })),
      ).toMatchObject({ status: 'candidate', evidence: 'reviewed' });
    }
  });

  test('a site that stops answering stays listed through one failed read, comes off at the second and is written off at the third', () => {
    const outcome = { ok: false, reason: 'timeout' } as const;
    const first = revalidate(input({ evidence: 'reviewed', outcome }));
    expect(first).toMatchObject({
      status: 'verified',
      evidence: 'reviewed',
      confidence: '0.800',
      failureCount: 1,
      checkedAt: false,
    });
    const second = revalidate(
      input({ evidence: 'reviewed', failureCount: 1, outcome }),
    );
    expect(second).toMatchObject({
      status: 'unreachable',
      evidence: 'reviewed',
      confidence: '0.800',
      failureCount: 2,
      checkedAt: true,
    });
    const third = revalidate(
      input({
        evidence: 'reviewed',
        status: 'unreachable',
        failureCount: 2,
        outcome,
      }),
    );
    expect(third).toMatchObject({ status: 'dead', evidence: 'reviewed' });
  });
});

describe('an owner’s pinned site that still serves its proof page', () => {
  // Fortnum & Mason, December 2026: nine failed reads of a homepage that answers our crawler 301 with nowhere to go.
  const home = 'https://www.fortnumandmason.com';
  const terms = 'https://www.fortnumandmason.com/terms-and-conditions';
  const owners = (over: Partial<RevalidateInput> = {}): RevalidateInput =>
    input({
      storedUrl: home,
      attemptedUrl: home,
      evidence: 'manual',
      status: 'dead',
      failureCount: 9,
      outcome: { ok: false, reason: 'http_error', status: 301 },
      pinned: true,
      proofPage: terms,
      proofPageAnswered: true,
      ...over,
    });

  test('is live: verified, its failures cleared, its tier and address kept', () => {
    const r = revalidate(owners());
    expect(r).toMatchObject({
      url: home,
      status: 'verified',
      evidence: 'manual',
      confidence: '1.000',
      failureCount: 0,
      live: true,
      verified: true,
      checkedAt: true,
    });
    // Null leaves the stored proof page as it is (mergeRevalidation).
    expect(r.evidenceUrl).toBeNull();
    expect(r.note).toContain('proof page');
  });

  test('a proof page that did not answer takes the failure path', () => {
    const r = revalidate(owners({ proofPageAnswered: false }));
    expect(r).toMatchObject({ status: 'dead', failureCount: 10, live: false });
  });

  test.each([301, 302, 308, 403, 429])(
    'a homepage answering %i declines our crawler',
    (status) => {
      const r = revalidate(
        owners({ outcome: { ok: false, reason: 'http_error', status } }),
      );
      expect(r.status).toBe('verified');
    },
  );

  test.each([401, 404, 410, 500, 503])(
    'a homepage answering %i is failing, not declining',
    (status) => {
      const r = revalidate(
        owners({ outcome: { ok: false, reason: 'http_error', status } }),
      );
      expect(r.live).toBe(false);
    },
  );

  test.each([
    'dns_or_refused',
    'timeout',
    'tls',
    'blocked_by_robots',
    'not_html',
    'too_large',
    'private_address',
  ] as const)('a read that failed with %s is not a decline', (reason) => {
    const r = revalidate(owners({ outcome: { ok: false, reason } }));
    expect(r.live).toBe(false);
  });

  test('a redirect loop, which names no status, is not a decline', () => {
    const r = revalidate(
      owners({ outcome: { ok: false, reason: 'http_error' } }),
    );
    expect(r.live).toBe(false);
  });

  test('only an address the owner pinned', () => {
    expect(revalidate(owners({ pinned: false })).live).toBe(false);
    expect(revalidate(owners({ pinned: undefined })).live).toBe(false);
  });

  test('the company’s own number on the site is kept the same way', () => {
    const r = revalidate(owners({ evidence: 'crn_on_page' }));
    expect(r).toMatchObject({ status: 'verified', evidence: 'crn_on_page' });
  });

  test.each([
    'registry',
    'registry_confirmed',
    'postcode_on_page',
    'name_and_place',
    'assessed',
    'reviewed',
  ] as const)(
    'a %s row is not: its proof is the sweep’s to read',
    (evidence) => {
      expect(revalidate(owners({ evidence })).live).toBe(false);
    },
  );

  test.each([
    ['none stored', null],
    ['the homepage itself', `${home}/`],
    ['a page of another site', 'https://www.fortnumandmason.co.uk/terms'],
    ['no web address', 'mailto:legal@fortnumandmason.com'],
  ])('a proof page that is %s keeps nothing', (_label, proofPage) => {
    expect(revalidate(owners({ proofPage })).live).toBe(false);
  });
});

describe('proofPageToAsk', () => {
  const site = {
    url: 'https://www.fortnumandmason.com',
    evidence: 'manual' as const,
    pinned: true,
    evidenceUrl: 'https://www.fortnumandmason.com/terms-and-conditions',
  };
  const declined = { reason: 'http_error' as const, status: 301 };

  test('names the proof page of a pinned site that declines our crawler', () => {
    expect(proofPageToAsk(site, declined)).toBe(site.evidenceUrl);
  });

  test('www and no www are one site', () => {
    const bare = { ...site, url: 'https://fortnumandmason.com' };
    expect(proofPageToAsk(bare, declined)).toBe(site.evidenceUrl);
  });

  test('names nothing for a site that is failing rather than declining', () => {
    expect(
      proofPageToAsk(site, { reason: 'http_error', status: 404 }),
    ).toBeNull();
    expect(proofPageToAsk(site, { reason: 'timeout' })).toBeNull();
  });

  test('names nothing for a row that is not the owner’s', () => {
    expect(proofPageToAsk({ ...site, pinned: false }, declined)).toBeNull();
    expect(
      proofPageToAsk({ ...site, evidence: 'reviewed' }, declined),
    ).toBeNull();
  });
});

describe('a site that answers our crawler with a challenge', () => {
  // December 2026: 574 proved rows of mapped companies were written off while their hosts answered our crawler with a refusal.
  const home = 'https://www.example.co.uk';
  const challenge = {
    ok: false as const,
    reason: 'http_error' as const,
    status: 403,
    challenged: true,
  };
  const proved = (over: Partial<RevalidateInput> = {}): RevalidateInput =>
    input({
      evidence: 'crn_on_page',
      status: 'verified',
      outcome: challenge,
      verifiedDaysAgo: 60,
      proofPage: `${home}/terms`,
      ...over,
    });
  /** A listed row's failed read that the rule does not keep: counted like any first failure, the row not stamped as checked. */
  const countedNotKept = {
    status: 'verified',
    failureCount: 1,
    checkedAt: false,
    live: false,
  } as const;

  test('a listed row is left as it was: listed, unstamped, its tier and address kept', () => {
    const r = revalidate(proved());
    expect(r).toMatchObject({
      url: home,
      status: 'verified',
      evidence: 'crn_on_page',
      confidence: '0.990',
      failureCount: 0,
      verified: false,
      live: false,
      hostAnswered: true,
      earlierProof: 'kept',
      checkedAt: true,
    });
    expect(r.evidenceUrl).toBeNull();
    expect(r.note).toContain('kept on the proof read 60 days ago');
  });

  test('written back, it is the row as stored, and no date moves', () => {
    const stored = {
      url: home,
      evidence: 'postcode_on_page' as const,
      evidenceUrl: `${home}/contact`,
      confidence: '0.850',
    };
    const merged = mergeRevalidation(
      stored,
      revalidate(proved({ evidence: 'postcode_on_page' })),
    );
    expect(merged).toEqual({
      ...stored,
      status: 'verified',
      failureCount: 0,
      stampCheckedAt: true,
      bumpVerifiedAt: false,
      clearVerifiedAt: false,
    });
  });

  test('kept, a failure an earlier pass counted against it is cleared: its site stands', () => {
    const r = revalidate(proved({ failureCount: 1 }));
    expect(r).toMatchObject({
      status: 'verified',
      failureCount: 0,
      earlierProof: 'kept',
      checkedAt: true,
    });
  });

  test.each([
    'manual',
    'crn_on_page',
    'registry_confirmed',
    'name_and_place',
    'postcode_on_page',
  ] as const)('a %s row stands on its proof', (evidence) => {
    expect(revalidate(proved({ evidence }))).toMatchObject({
      status: 'verified',
      evidence,
      earlierProof: 'kept',
    });
  });

  test('a bare registry row does not: nothing was read on its site', () => {
    const r = revalidate(proved({ evidence: 'registry' }));
    expect(r).toMatchObject(countedNotKept);
    expect(r.earlierProof).toBeUndefined();
    // So a second challenge takes it off, where a proved row would be kept again.
    const second = revalidate(
      proved({ evidence: 'registry', failureCount: r.failureCount }),
    );
    expect(second).toMatchObject({ status: 'unreachable', failureCount: 2 });
    expect(second.earlierProof).toBeUndefined();
  });

  test.each([401, 403, 429, 503])(
    'a challenge comes with a status that refuses or defers: %i',
    (status) => {
      const r = revalidate(proved({ outcome: { ...challenge, status } }));
      expect(r.earlierProof).toBe('kept');
    },
  );

  test.each([404, 410, 409, 418, 451, 500, 502, undefined])(
    'a page that is gone or broken is no challenge, whatever its text says: %p',
    (status) => {
      const r = revalidate(proved({ outcome: { ...challenge, status } }));
      expect(r).toMatchObject(countedNotKept);
      expect(r.earlierProof).toBeUndefined();
    },
  );

  // A row moved to another address loses its proof page; a site chosen with no proof never had one, and stands only once a pass has checked it.
  test.each([
    null,
    undefined,
    '',
    'https://elsewhere.example/terms',
    'not a url',
  ])(
    'a row with no proof page on the site it lists stands on nothing: %p',
    (proofPage) => {
      for (const evidence of ['crn_on_page', 'reviewed', 'assessed'] as const) {
        const r = revalidate(proved({ evidence, proofPage }));
        expect(r).toMatchObject(countedNotKept);
        expect(r.earlierProof).toBeUndefined();
      }
    },
  );

  test('the proof page counts on either form of the site’s host', () => {
    const r = revalidate(proved({ proofPage: 'http://example.co.uk/terms' }));
    expect(r.earlierProof).toBe('kept');
  });

  test('a refusal that names no challenge still fails: an emptied host sends the same', () => {
    for (const challenged of [false, undefined]) {
      const outcome = { ...challenge, challenged };
      const r = revalidate(proved({ outcome }));
      expect(r).toMatchObject(countedNotKept);
      expect(r.earlierProof).toBeUndefined();
      // The second such refusal takes the row off.
      expect(
        revalidate(proved({ outcome, failureCount: r.failureCount })),
      ).toMatchObject({ status: 'unreachable', failureCount: 2 });
    }
  });

  test.each([
    'dns_or_refused',
    'timeout',
    'tls',
    'blocked_by_robots',
    'not_html',
    'too_large',
    'private_address',
  ] as const)('a read that failed with %s is no challenge', (reason) => {
    const r = revalidate(
      proved({ outcome: { ok: false, reason, challenged: true } }),
    );
    expect(r).toMatchObject(countedNotKept);
    expect(r.earlierProof).toBeUndefined();
    // Nor with a status a challenge comes with.
    const withStatus = revalidate(
      proved({ outcome: { ok: false, reason, status: 403, challenged: true } }),
    );
    expect(withStatus).toMatchObject(countedNotKept);
    expect(withStatus.earlierProof).toBeUndefined();
  });

  test('the proof stands for PROOF_STANDS_DAYS and not a day longer, so nothing is immortal', () => {
    expect(
      revalidate(proved({ verifiedDaysAgo: PROOF_STANDS_DAYS })),
    ).toMatchObject({ status: 'verified', earlierProof: 'kept' });
    const late = proved({ verifiedDaysAgo: PROOF_STANDS_DAYS + 0.01 });
    const first = revalidate(late);
    expect(first).toMatchObject(countedNotKept);
    expect(first.earlierProof).toBeUndefined();
    const second = revalidate({ ...late, failureCount: first.failureCount });
    expect(second).toMatchObject({ status: 'unreachable', failureCount: 2 });
    const third = revalidate({
      ...late,
      status: second.status,
      failureCount: second.failureCount,
    });
    expect(third.status).toBe('dead');
  });

  test('a proof no pass has dated stands on nothing', () => {
    for (const verifiedDaysAgo of [
      null,
      undefined,
      Number.NaN,
      -1,
      Number.POSITIVE_INFINITY,
    ]) {
      const r = revalidate(proved({ verifiedDaysAgo }));
      expect(r).toMatchObject(countedNotKept);
      expect(r.earlierProof).toBeUndefined();
    }
  });

  test('a row an earlier pass took off stays off', () => {
    const unreachable = revalidate(
      proved({ status: 'unreachable', failureCount: 2 }),
    );
    expect(unreachable).toMatchObject({ status: 'dead', failureCount: 3 });
    const dead = revalidate(proved({ status: 'dead', failureCount: 4 }));
    expect(dead).toMatchObject({ status: 'dead', failureCount: 5 });
  });

  test.each(['candidate', 'pending', 'none'] as const)(
    'a %s row is not listed by a challenge',
    (status) => {
      expect(revalidate(proved({ status })).status).not.toBe('verified');
    },
  );

  test('a row that fails says a challenge was met', () => {
    const r = revalidate(proved({ evidence: 'registry' }));
    expect(r.note).toContain('a challenge');
    expect(r.note).toContain('host answered');
  });

  test('an owner’s pinned site whose proof page answers is read, not left standing', () => {
    const r = revalidate(
      proved({
        evidence: 'manual',
        pinned: true,
        proofPage: `${home}/terms`,
        proofPageAnswered: true,
      }),
    );
    expect(r).toMatchObject({ status: 'verified', live: true, verified: true });
    expect(r.earlierProof).toBeUndefined();
  });
});

describe('a site chosen with no proof that answers our crawler with a challenge', () => {
  // December 2026: none of the 6,519 listed reviewed and assessed rows held a proof page, so none could stand on a challenge.
  const home = 'https://www.example.co.uk';
  const challenge = {
    ok: false as const,
    reason: 'http_error' as const,
    status: 403,
    challenged: true,
  };
  const chosen = (over: Partial<RevalidateInput> = {}): RevalidateInput =>
    input({
      evidence: 'reviewed',
      status: 'verified',
      outcome: challenge,
      verifiedDaysAgo: 7,
      proofPage: null,
      everChecked: true,
      ...over,
    });
  /** Two failed reads in a row: what each left. */
  const readTwice = (over: Partial<RevalidateInput>) => {
    const first = revalidate(chosen(over));
    const second = revalidate(
      chosen({
        ...over,
        status: first.status,
        failureCount: first.failureCount,
      }),
    );
    return { first, second };
  };

  test.each([
    ['reviewed', '0.800'],
    ['assessed', '0.750'],
  ] as const)(
    '%s: a site a pass has checked stays listed, pass after pass',
    (evidence, confidence) => {
      const { first, second } = readTwice({ evidence });
      for (const r of [first, second]) {
        expect(r).toMatchObject({
          url: home,
          status: 'verified',
          evidence,
          confidence,
          failureCount: 0,
          checkedAt: true,
          verified: false,
          live: false,
          hostAnswered: true,
          earlierProof: 'kept',
        });
        expect(r.evidenceUrl).toBeNull();
        expect(r.note).toContain('kept on the check made 7 days ago');
      }
    },
  );

  test('written back, it is the row as stored, and no date moves', () => {
    const stored = {
      url: home,
      evidence: 'reviewed' as const,
      evidenceUrl: null,
      confidence: '0.800',
    };
    expect(mergeRevalidation(stored, revalidate(chosen()))).toEqual({
      ...stored,
      status: 'verified',
      failureCount: 0,
      stampCheckedAt: true,
      bumpVerifiedAt: false,
      clearVerifiedAt: false,
    });
  });

  test('a failure counted against it is cleared: its site answered', () => {
    expect(revalidate(chosen({ failureCount: 1 }))).toMatchObject({
      status: 'verified',
      failureCount: 0,
      earlierProof: 'kept',
    });
  });

  test.each<[string, Partial<RevalidateInput>]>([
    ['one no pass has checked where it is', { everChecked: false }],
    ['one not said to be checked', { everChecked: undefined }],
    [
      'one holding a proof page on another site',
      { proofPage: 'https://elsewhere.example/terms' },
    ],
    ['one no pass has verified', { verifiedDaysAgo: null }],
    ['a verification of no known age', { verifiedDaysAgo: Number.NaN }],
    ['one dated ahead of now', { verifiedDaysAgo: -1 }],
    ['one older than the limit', { verifiedDaysAgo: PROOF_STANDS_DAYS + 0.01 }],
    [
      'a refusal that names no challenge',
      { outcome: { ...challenge, challenged: false } },
    ],
    [
      'a page that is gone, whatever its text says',
      { outcome: { ...challenge, status: 404 } },
    ],
    ['a read that timed out', { outcome: { ok: false, reason: 'timeout' } }],
    [
      'a robots ban',
      { outcome: { ok: false, reason: 'blocked_by_robots', ownBan: true } },
    ],
  ])('does not keep %s: off at the second read', (_label, over) => {
    const { first, second } = readTwice(over);
    expect(first).toMatchObject({
      status: 'verified',
      failureCount: 1,
      checkedAt: false,
    });
    expect(second).toMatchObject({ status: 'unreachable', failureCount: 2 });
    expect(first.earlierProof).toBeUndefined();
    expect(second.earlierProof).toBeUndefined();
  });

  test('the check stands to the last day of the limit', () => {
    expect(
      revalidate(chosen({ verifiedDaysAgo: PROOF_STANDS_DAYS })),
    ).toMatchObject({ status: 'verified', earlierProof: 'kept' });
  });

  test.each([
    'manual',
    'crn_on_page',
    'registry_confirmed',
    'registry',
    'name_and_place',
    'postcode_on_page',
  ] as const)(
    '%s: a row gains nothing by a check, it stands on a proof page or not at all',
    (evidence) => {
      const { first, second } = readTwice({ evidence });
      expect(first).toMatchObject({ failureCount: 1, checkedAt: false });
      expect(second).toMatchObject({ status: 'unreachable', failureCount: 2 });
    },
  );

  test('a row an earlier pass took off stays off, an operator’s pass included: the read that took it off stamped it too', () => {
    for (const relistChallenged of [false, true]) {
      for (const evidence of ['reviewed', 'assessed'] as const) {
        const unreachable = revalidate(
          chosen({
            evidence,
            status: 'unreachable',
            failureCount: 2,
            relistChallenged,
          }),
        );
        expect(unreachable).toMatchObject({ status: 'dead', failureCount: 3 });
        expect(unreachable.earlierProof).toBeUndefined();
        const dead = revalidate(
          chosen({
            evidence,
            status: 'dead',
            failureCount: 4,
            relistChallenged,
          }),
        );
        expect(dead).toMatchObject({ status: 'dead', failureCount: 5 });
        expect(dead.earlierProof).toBeUndefined();
      }
    }
  });

  test('one that holds a proof page on its site is put back by an operator’s pass, as before', () => {
    const r = revalidate(
      chosen({
        status: 'dead',
        failureCount: 4,
        proofPage: `${home}/about`,
        relistChallenged: true,
      }),
    );
    expect(r).toMatchObject({ status: 'verified', earlierProof: 'relisted' });
    expect(r.note).toContain('put back on the check made 7 days ago');
  });

  test.each(['candidate', 'pending', 'none'] as const)(
    'a %s row is not listed by it',
    (status) => {
      expect(revalidate(chosen({ status })).status).not.toBe('verified');
    },
  );
});

describe('an owner’s pinned site whose robots.txt keeps our reader out', () => {
  const home = 'https://www.example.co.uk';
  const ban = {
    ok: false as const,
    reason: 'blocked_by_robots' as const,
    ownBan: true,
  };
  const owners = (over: Partial<RevalidateInput> = {}): RevalidateInput =>
    input({
      evidence: 'manual',
      status: 'verified',
      pinned: true,
      proofPage: null,
      verifiedDaysAgo: 35,
      outcome: ban,
      ...over,
    });
  /** Two failed reads in a row: what each left. */
  const readTwice = (over: Partial<RevalidateInput>) => {
    const first = revalidate(owners(over));
    const second = revalidate(
      owners({
        ...over,
        status: first.status,
        failureCount: first.failureCount,
      }),
    );
    return { first, second };
  };

  test('stays listed, pass after pass', () => {
    const { first, second } = readTwice({});
    for (const r of [first, second]) {
      expect(r).toMatchObject({
        url: home,
        status: 'verified',
        evidence: 'manual',
        confidence: '1.000',
        failureCount: 0,
        checkedAt: true,
        verified: false,
        live: false,
        hostAnswered: true,
        keptOnOwnersWord: true,
      });
    }
  });

  test('written back, it is the row as stored, and the owner’s date does not move', () => {
    const stored = {
      url: home,
      evidence: 'manual' as const,
      evidenceUrl: null,
      confidence: '1.000',
    };
    expect(mergeRevalidation(stored, revalidate(owners()))).toEqual({
      ...stored,
      status: 'verified',
      failureCount: 0,
      stampCheckedAt: true,
      bumpVerifiedAt: false,
      clearVerifiedAt: false,
    });
  });

  test('a failure counted against it is cleared: its site answered', () => {
    expect(revalidate(owners({ failureCount: 1 }))).toMatchObject({
      status: 'verified',
      failureCount: 0,
      keptOnOwnersWord: true,
    });
  });

  test.each<[string, Partial<RevalidateInput>]>([
    ['an address the owner did not pin', { pinned: false }],
    ['one not said to be pinned', { pinned: undefined }],
    ['the company’s own number on the site', { evidence: 'crn_on_page' }],
    ['a reviewed site', { evidence: 'reviewed' }],
    ['a registry site', { evidence: 'registry_confirmed' }],
    ['a site never verified', { verifiedDaysAgo: null }],
    ['a verification of no known age', { verifiedDaysAgo: Number.NaN }],
    ['one dated ahead of now', { verifiedDaysAgo: -1 }],
    ['one older than the limit', { verifiedDaysAgo: PROOF_STANDS_DAYS + 0.01 }],
    [
      'a ban that is not the site’s own',
      { outcome: { ok: false, reason: 'blocked_by_robots' } },
    ],
  ])('does not keep %s: off at the second read', (_label, over) => {
    const { first, second } = readTwice(over);
    expect(first).toMatchObject({ failureCount: 1, checkedAt: false });
    expect(second).toMatchObject({ status: 'unreachable', failureCount: 2 });
    expect(first.keptOnOwnersWord).toBeUndefined();
    expect(second.keptOnOwnersWord).toBeUndefined();
  });

  test.each([
    'http_error',
    'tls',
    'dns_or_refused',
    'timeout',
    'private_address',
    'not_html',
    'too_large',
    'address_paused',
  ] as const)('nor through a read that failed with %s', (reason) => {
    const { second } = readTwice({
      outcome: { ok: false, reason, ownBan: true },
    });
    expect(second).toMatchObject({ status: 'unreachable', failureCount: 2 });
  });

  test('the owner’s check stands to the last day of the limit', () => {
    expect(
      revalidate(owners({ verifiedDaysAgo: PROOF_STANDS_DAYS })),
    ).toMatchObject({ status: 'verified', keptOnOwnersWord: true });
  });

  test('a row an earlier pass took off stays off, an operator’s pass included', () => {
    for (const relistChallenged of [false, true]) {
      expect(
        revalidate(
          owners({ status: 'unreachable', failureCount: 2, relistChallenged }),
        ),
      ).toMatchObject({ status: 'dead', failureCount: 3 });
    }
  });

  test.each(['candidate', 'pending', 'none'] as const)(
    'a %s row is not listed by it',
    (status) => {
      expect(revalidate(owners({ status })).status).not.toBe('verified');
    },
  );
});

describe('an operator’s pass that puts challenged rows back', () => {
  const challenge = {
    ok: false as const,
    reason: 'http_error' as const,
    status: 403,
    challenged: true,
  };
  const takenOff = (over: Partial<RevalidateInput> = {}): RevalidateInput =>
    input({
      evidence: 'postcode_on_page',
      status: 'dead',
      failureCount: 4,
      outcome: challenge,
      verifiedDaysAgo: 75,
      proofPage: 'https://www.example.co.uk/contact',
      relistChallenged: true,
      ...over,
    });

  test('puts back a row an earlier pass wrote off: listed, its failures cleared, unstamped', () => {
    const r = revalidate(takenOff());
    expect(r).toMatchObject({
      status: 'verified',
      evidence: 'postcode_on_page',
      confidence: '0.850',
      failureCount: 0,
      verified: false,
      live: false,
      earlierProof: 'relisted',
    });
    expect(r.note).toContain('put back on the proof read 75 days ago');
  });

  test('an unreachable row too', () => {
    const r = revalidate(takenOff({ status: 'unreachable', failureCount: 1 }));
    expect(r).toMatchObject({ status: 'verified', earlierProof: 'relisted' });
  });

  test('only when asked for', () => {
    for (const relistChallenged of [false, undefined]) {
      const r = revalidate(takenOff({ relistChallenged }));
      expect(r).toMatchObject({ status: 'dead', failureCount: 5 });
    }
  });

  test('only on a challenge, and only while the proof stands', () => {
    expect(
      revalidate(takenOff({ outcome: { ...challenge, challenged: false } }))
        .status,
    ).toBe('dead');
    expect(
      revalidate(takenOff({ outcome: { ok: false, reason: 'timeout' } }))
        .status,
    ).toBe('dead');
    expect(
      revalidate(takenOff({ verifiedDaysAgo: PROOF_STANDS_DAYS + 1 })).status,
    ).toBe('dead');
    expect(revalidate(takenOff({ verifiedDaysAgo: null })).status).toBe('dead');
    expect(revalidate(takenOff({ proofPage: null })).status).toBe('dead');
    expect(
      revalidate(takenOff({ outcome: { ...challenge, status: 404 } })).status,
    ).toBe('dead');
  });

  test('never a bare registry row, nor a tier that does not land verified', () => {
    for (const evidence of [
      'registry',
      'registry_unconfirmed',
      'llm_adjudicated',
      'domain_similarity',
      'none',
    ] as const) {
      expect(revalidate(takenOff({ evidence })).status).toBe('dead');
    }
  });

  test.each(['candidate', 'pending', 'none'] as const)(
    'a %s row was not taken off by a failed read, so it is not put back',
    (status) => {
      expect(revalidate(takenOff({ status })).status).not.toBe('verified');
    },
  );

  test('never a name_and_place row: one found without its proof keeps its tier, so the stored row cannot say it was listed', () => {
    for (const status of ['unreachable', 'dead'] as const) {
      const r = revalidate(takenOff({ evidence: 'name_and_place', status }));
      expect(r.status).toBe('dead');
      expect(r.earlierProof).toBeUndefined();
    }
    // Listed, it is kept as any proved row is.
    const listed = revalidate(
      takenOff({
        evidence: 'name_and_place',
        status: 'verified',
        failureCount: 0,
      }),
    );
    expect(listed.earlierProof).toBe('kept');
  });

  test('a row held on a read and failed since is not put back: the read cleared the date its proof stood on', () => {
    const site = {
      evidence: 'postcode_on_page' as const,
      proofPage: 'https://www.example.co.uk/contact',
    };
    // A read finds a parked page: held, and the date goes.
    const held = revalidate(
      input({
        ...site,
        status: 'verified',
        outcome: { ok: true },
        looksParked: true,
        verifiedDaysAgo: 30,
      }),
    );
    expect(held).toMatchObject({ status: 'candidate', verified: false });
    const written = mergeRevalidation(
      {
        url: 'https://www.example.co.uk',
        evidence: site.evidence,
        evidenceUrl: site.proofPage,
        confidence: '0.850',
      },
      held,
    );
    expect(written.clearVerifiedAt).toBe(true);
    // Two later passes time out, then an operator's pass meets a challenge: no date, so nothing to stand on.
    const timedOut = (failureCount: number) =>
      revalidate(
        input({
          ...site,
          status: 'candidate',
          failureCount,
          outcome: { ok: false, reason: 'timeout' },
          verifiedDaysAgo: null,
        }),
      );
    expect(timedOut(0)).toMatchObject({ status: 'candidate', failureCount: 1 });
    expect(timedOut(1)).toMatchObject({
      status: 'unreachable',
      failureCount: 2,
    });
    const operators = revalidate(
      takenOff({
        ...site,
        status: 'unreachable',
        failureCount: 2,
        verifiedDaysAgo: null,
      }),
    );
    expect(operators).toMatchObject({ status: 'dead', failureCount: 3 });
    expect(operators.earlierProof).toBeUndefined();
  });

  test('a listed row it meets is kept, not counted as put back', () => {
    const r = revalidate(takenOff({ status: 'verified', failureCount: 0 }));
    expect(r).toMatchObject({ status: 'verified', earlierProof: 'kept' });
  });
});

describe('standsOnEarlierProof', () => {
  const row = {
    url: 'https://www.example.co.uk',
    evidence: 'crn_on_page' as const,
    evidenceUrl: 'https://www.example.co.uk/terms',
    verifiedDaysAgo: 30,
  };
  const challenge = {
    reason: 'http_error' as const,
    status: 403,
    challenged: true,
  };

  test('a proved row met by a challenge stands', () => {
    expect(standsOnEarlierProof(row, challenge)).toBe(true);
  });

  test('a refusal that is not a challenge does not', () => {
    expect(
      standsOnEarlierProof(row, { reason: 'http_error', status: 403 }),
    ).toBe(false);
    expect(
      standsOnEarlierProof(row, { reason: 'timeout', challenged: true }),
    ).toBe(false);
    expect(standsOnEarlierProof(row, { ...challenge, status: 404 })).toBe(
      false,
    );
  });

  test('nor a row whose proof was not read on the site it lists', () => {
    expect(standsOnEarlierProof({ ...row, evidenceUrl: null }, challenge)).toBe(
      false,
    );
    expect(
      standsOnEarlierProof(
        { ...row, evidenceUrl: 'https://elsewhere.example/terms' },
        challenge,
      ),
    ).toBe(false);
    expect(standsOnEarlierProof({ ...row, url: 'not a url' }, challenge)).toBe(
      false,
    );
  });

  test('the day the proof was read counts, to the limit', () => {
    const at = (verifiedDaysAgo: number | null) =>
      standsOnEarlierProof({ ...row, verifiedDaysAgo }, challenge);
    expect(at(0)).toBe(true);
    expect(at(PROOF_STANDS_DAYS)).toBe(true);
    expect(at(PROOF_STANDS_DAYS + 1)).toBe(false);
    expect(at(null)).toBe(false);
  });

  test.each(['reviewed', 'assessed'] as const)(
    '%s: a site with no proof page stands on a pass’s check at the address it lists',
    (evidence) => {
      const chosen = { ...row, evidence, evidenceUrl: null, everChecked: true };
      expect(standsOnEarlierProof(chosen, challenge)).toBe(true);
      for (const everChecked of [false, undefined]) {
        expect(
          standsOnEarlierProof({ ...chosen, everChecked }, challenge),
        ).toBe(false);
      }
      for (const verifiedDaysAgo of [null, PROOF_STANDS_DAYS + 1]) {
        expect(
          standsOnEarlierProof({ ...chosen, verifiedDaysAgo }, challenge),
        ).toBe(false);
      }
      expect(
        standsOnEarlierProof({ ...chosen, url: 'not a url' }, challenge),
      ).toBe(false);
      expect(
        standsOnEarlierProof(chosen, { reason: 'http_error', status: 403 }),
      ).toBe(false);
    },
  );

  test('a proof page it does hold must be on the site it lists, checked or not', () => {
    const chosen = { ...row, evidence: 'reviewed' as const, everChecked: true };
    expect(standsOnEarlierProof(chosen, challenge)).toBe(true);
    expect(
      standsOnEarlierProof({ ...chosen, everChecked: false }, challenge),
    ).toBe(true);
    expect(
      standsOnEarlierProof(
        { ...chosen, evidenceUrl: 'https://elsewhere.example/terms' },
        challenge,
      ),
    ).toBe(false);
  });

  test.each([
    'manual',
    'crn_on_page',
    'registry_confirmed',
    'registry',
    'name_and_place',
    'postcode_on_page',
    'llm_adjudicated',
  ] as const)('a check is no proof at the %s tier', (evidence) => {
    expect(
      standsOnEarlierProof(
        { ...row, evidence, evidenceUrl: null, everChecked: true },
        challenge,
      ),
    ).toBe(false);
  });
});
