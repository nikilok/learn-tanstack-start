import { describe, expect, test } from 'bun:test';

import type { ExistingWebsite, ProposedWebsite } from './decide.ts';
import {
  CHOSEN_EVIDENCE,
  decideWebsite,
  evidenceConfidence,
  evidenceRank,
  statusForEvidence,
  upgradeOnlyPredicateSql,
  type WebsiteEvidence,
} from './decide.ts';

const existing = (over: Partial<ExistingWebsite> = {}): ExistingWebsite => ({
  url: 'https://www.example.co.uk',
  status: 'verified',
  evidence: 'registry',
  source: 'cqc',
  ...over,
});

const proposed = (over: Partial<ProposedWebsite> = {}): ProposedWebsite => ({
  url: 'https://www.example.co.uk',
  evidence: 'registry',
  source: 'cqc',
  ...over,
});

describe('statusForEvidence', () => {
  test('registry and page-found evidence are verified', () => {
    expect(statusForEvidence('crn_on_page')).toBe('verified');
    expect(statusForEvidence('registry')).toBe('verified');
    expect(statusForEvidence('postcode_on_page')).toBe('verified');
    expect(statusForEvidence('name_and_place')).toBe('verified');
    expect(statusForEvidence('manual')).toBe('verified');
  });

  test('an assessed row lands verified, so its own arm can publish it', () => {
    expect(statusForEvidence('assessed')).toBe('verified');
  });

  test('a reviewed row lands verified, so its own arm can publish it', () => {
    expect(statusForEvidence('reviewed')).toBe('verified');
  });

  test('uncorroborated evidence stays a candidate and is never rendered', () => {
    expect(statusForEvidence('llm_adjudicated')).toBe('candidate');
    expect(statusForEvidence('domain_similarity')).toBe('candidate');
    expect(statusForEvidence('registry_unconfirmed')).toBe('candidate');
  });

  test('none is its own terminal status, not a candidate', () => {
    expect(statusForEvidence('none')).toBe('none');
  });
});

describe('evidenceRank', () => {
  test('orders the ladder as documented', () => {
    const ladder: WebsiteEvidence[] = [
      'none',
      'domain_similarity',
      'registry_unconfirmed',
      'llm_adjudicated',
      'assessed',
      'reviewed',
      'postcode_on_page',
      'name_and_place',
      'registry',
      'crn_on_page',
      'manual',
    ];
    const ranks = ladder.map(evidenceRank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  test('every candidate tier ranks below every verified tier', () => {
    const candidates: WebsiteEvidence[] = [
      'domain_similarity',
      'registry_unconfirmed',
      'llm_adjudicated',
    ];
    const verified: WebsiteEvidence[] = [
      'assessed',
      'reviewed',
      'postcode_on_page',
      'name_and_place',
      'registry',
      'crn_on_page',
      'manual',
    ];
    const ceiling = Math.max(...candidates.map(evidenceRank));
    const floor = Math.min(...verified.map(evidenceRank));
    expect(ceiling).toBeLessThan(floor);
  });

  test('name_and_place sits above the postcode tier and below a registry join', () => {
    // The sweep promotes on any postcode it reads; a lower rung would trade a
    // published proof for a postcode row the share limit may hold back.
    const row = existing({
      url: 'https://quillmere.co.uk',
      evidence: 'name_and_place',
      source: 'search',
    });
    expect(
      decideWebsite(
        row,
        proposed({
          url: 'https://other.co.uk',
          evidence: 'postcode_on_page',
          source: 'search',
        }),
      ),
    ).toEqual({ action: 'keep' });
    expect(
      decideWebsite(row, proposed({ url: 'https://other.co.uk' })),
    ).toEqual({ action: 'update' });
  });

  test('assessed sits below every proof and above every unproven tier', () => {
    // A choice between search results, not a proof: a number, a postcode or the
    // two-signal rule found later replaces it, and no weaker tier can.
    const row = existing({
      url: 'https://quillmere.co.uk',
      evidence: 'assessed',
      source: 'search',
    });
    for (const evidence of [
      'postcode_on_page',
      'name_and_place',
      'crn_on_page',
    ] as const) {
      expect(
        decideWebsite(
          row,
          proposed({ url: 'https://other.co.uk', evidence, source: 'search' }),
        ),
      ).toEqual({ action: 'update' });
    }
    for (const evidence of [
      'llm_adjudicated',
      'registry_unconfirmed',
      'domain_similarity',
    ] as const) {
      expect(
        decideWebsite(
          row,
          proposed({ url: 'https://other.co.uk', evidence, source: 'search' }),
        ),
      ).toEqual({ action: 'keep' });
    }
  });

  test('reviewed sits below every proof, above the fallback choice and every unproven tier', () => {
    // No proof on the site either: any proof found later replaces it. It
    // outranks the fallback's choice and loses to nothing weaker.
    const row = existing({
      url: 'https://quillmere.co.uk',
      evidence: 'reviewed',
      source: 'search',
    });
    for (const evidence of [
      'postcode_on_page',
      'name_and_place',
      'registry',
      'crn_on_page',
    ] as const) {
      expect(
        decideWebsite(
          row,
          proposed({ url: 'https://other.co.uk', evidence, source: 'search' }),
        ),
      ).toEqual({ action: 'update' });
    }
    for (const evidence of [
      'assessed',
      'llm_adjudicated',
      'registry_unconfirmed',
      'domain_similarity',
    ] as const) {
      expect(
        decideWebsite(
          row,
          proposed({ url: 'https://other.co.uk', evidence, source: 'search' }),
        ),
      ).toEqual({ action: 'keep' });
    }
    expect(evidenceRank('reviewed')).toBe(evidenceRank('assessed') + 1);
    expect(evidenceRank('reviewed')).toBe(evidenceRank('postcode_on_page') - 1);
    expect(evidenceConfidence('reviewed')).toBe(0.8);
  });

  test('the tiers chosen without a proof are the fallback choice and the reviewed one', () => {
    // The sweep's hold reads this set; a tier added to it must land verified
    // and stay below the weakest proof.
    expect([...CHOSEN_EVIDENCE].sort()).toEqual(['assessed', 'reviewed']);
    for (const evidence of CHOSEN_EVIDENCE) {
      expect(statusForEvidence(evidence)).toBe('verified');
      expect(evidenceRank(evidence)).toBeLessThan(
        evidenceRank('postcode_on_page'),
      );
    }
  });

  test('an unconfirmed registry row is not promoted by an LLM agreeing', () => {
    // The two tie deliberately, so neither can overwrite the other.
    expect(evidenceRank('registry_unconfirmed')).toBe(
      evidenceRank('llm_adjudicated'),
    );
  });

  test('confidence orders identically to rank, so SQL can guard on it', () => {
    // A writer enforces upgrade-only with `confidence < $new`; if the two ever
    // disagree, that guard silently stops matching the ladder.
    const all: WebsiteEvidence[] = [
      'none',
      'domain_similarity',
      'registry_unconfirmed',
      'llm_adjudicated',
      'assessed',
      'reviewed',
      'postcode_on_page',
      'name_and_place',
      'registry',
      'crn_on_page',
      'manual',
    ];
    for (const a of all) {
      for (const b of all) {
        expect(
          Math.sign(evidenceRank(a) - evidenceRank(b)),
          `rank/confidence disagree for ${a} vs ${b}`,
        ).toBe(Math.sign(evidenceConfidence(a) - evidenceConfidence(b)));
      }
    }
  });
});

describe('decideWebsite', () => {
  test('writes when there is nothing stored', () => {
    expect(decideWebsite(null, proposed())).toEqual({ action: 'update' });
  });

  test('promotes on stronger evidence', () => {
    const result = decideWebsite(
      existing({ evidence: 'llm_adjudicated', status: 'candidate' }),
      proposed({ evidence: 'crn_on_page' }),
    );
    expect(result).toEqual({ action: 'update' });
  });

  test('never demotes on weaker evidence, even with a different url', () => {
    const result = decideWebsite(
      existing({ evidence: 'crn_on_page' }),
      proposed({ evidence: 'domain_similarity', url: 'https://other.co.uk' }),
    );
    expect(result).toEqual({ action: 'keep' });
  });

  test('an owner-set website outranks every discoverer', () => {
    const result = decideWebsite(
      existing({ evidence: 'manual' }),
      proposed({ evidence: 'crn_on_page', url: 'https://other.co.uk' }),
    );
    expect(result).toEqual({ action: 'conflict' });
  });

  test('a discoverer agreeing with the owner is a no-op, not a conflict', () => {
    const result = decideWebsite(
      existing({ evidence: 'manual' }),
      proposed({ evidence: 'crn_on_page' }),
    );
    expect(result).toEqual({ action: 'keep' });
  });

  test('two registries naming the same site agree silently', () => {
    expect(decideWebsite(existing(), proposed())).toEqual({ action: 'keep' });
  });

  test('two DIFFERENT registries naming different sites surface as a conflict', () => {
    // CQC and Wikidata overlap on ~23 companies; run order must not decide.
    const result = decideWebsite(
      existing({ url: 'https://cqc-says.co.uk', source: 'cqc' }),
      proposed({ url: 'https://wikidata-says.co.uk', source: 'wikidata' }),
    );
    expect(result).toEqual({ action: 'conflict' });
  });

  test('the SAME registry revising its own address is an update, not a standoff', () => {
    // A provider moving domains is the common case, and it arrives at the same
    // rank from the same source. Treating it as a conflict froze the stale URL
    // permanently: a later 'dead' status never lowers `evidence`, so the
    // correction could never outrank the value it was meant to replace.
    const result = decideWebsite(
      existing({ url: 'https://old-domain.co.uk', source: 'cqc' }),
      proposed({ url: 'https://new-domain.co.uk', source: 'cqc' }),
    );
    expect(result).toEqual({ action: 'update' });
  });

  test('a same-source correction still works once the row went dead', () => {
    const result = decideWebsite(
      existing({
        url: 'https://old-domain.co.uk',
        source: 'cqc',
        status: 'dead',
      }),
      proposed({ url: 'https://new-domain.co.uk', source: 'cqc' }),
    );
    expect(result).toEqual({ action: 'update' });
  });

  test('the SQL guard admits every case decideWebsite calls an update', () => {
    // The bug this pins: decideWebsite gained same-source corrections while the
    // hand-written SQL still required a strictly HIGHER confidence, so a
    // registry revising its own URL was accepted in process and then silently
    // dropped by the database (0.95 < 0.95 is false). Both now come from
    // upgradeOnlyPredicateSql, and these are the clauses that make the three
    // update paths reachable.
    const predicate = upgradeOnlyPredicateSql();
    // stronger tier wins
    expect(predicate).toContain('< excluded.confidence');
    // same tier wins when, and only when, it is the same source
    expect(predicate).toContain(
      '= excluded.confidence AND company_websites.source = excluded.source',
    );
    // manual stays terminal
    expect(predicate).toContain("company_websites.evidence <> 'manual'");
  });

  test('the SQL guard is emitted for the table it is applied to', () => {
    expect(upgradeOnlyPredicateSql('other_table')).not.toContain(
      'company_websites',
    );
    expect(upgradeOnlyPredicateSql('other_table')).toContain('other_table');
  });

  test('an unknown prior source cannot claim to be the same source', () => {
    const result = decideWebsite(
      existing({ url: 'https://a.co.uk', source: null }),
      proposed({ url: 'https://b.co.uk', source: 'cqc' }),
    );
    expect(result).toEqual({ action: 'conflict' });
  });

  test('an empty finding never overwrites a stored answer', () => {
    expect(
      decideWebsite(existing(), proposed({ evidence: 'none', url: null })),
    ).toEqual({ action: 'keep' });
    expect(decideWebsite(existing(), proposed({ url: null }))).toEqual({
      action: 'keep',
    });
  });

  test('a dead row is revived by fresh evidence', () => {
    const result = decideWebsite(
      existing({ status: 'dead', evidence: 'domain_similarity' }),
      proposed({ evidence: 'registry' }),
    );
    expect(result).toEqual({ action: 'update' });
  });
});

describe('decideWebsite — dead rows accept corrections', () => {
  test('a dead row does not outrank a fresh address from a weaker source', () => {
    // Identity evidence is evidence about a URL. Once the sweep proves that URL
    // is gone, crn_on_page (0.99) must stop blocking the registry's new one
    // (0.95) — otherwise a company that moves domain is frozen dead forever and
    // every monthly import silently discards the correction.
    const result = decideWebsite(
      existing({
        url: 'https://old-domain.co.uk',
        evidence: 'crn_on_page',
        status: 'dead',
      }),
      proposed({ url: 'https://new-domain.co.uk', evidence: 'registry' }),
    );
    expect(result).toEqual({ action: 'update' });
  });

  test('a dead row naming the same site is still a no-op', () => {
    const result = decideWebsite(
      existing({
        url: 'https://www.acme.co.uk',
        evidence: 'crn_on_page',
        status: 'dead',
      }),
      proposed({ url: 'https://acme.co.uk', evidence: 'registry' }),
    );
    expect(result).toEqual({ action: 'keep' });
  });

  test('a LIVE row keeps outranking a weaker proposal, as before', () => {
    const result = decideWebsite(
      existing({ evidence: 'crn_on_page', status: 'verified' }),
      proposed({ url: 'https://other.co.uk', evidence: 'registry' }),
    );
    expect(result).toEqual({ action: 'keep' });
  });

  test('the SQL guard admits dead-row corrections too', () => {
    expect(upgradeOnlyPredicateSql()).toContain(
      "company_websites.status = 'dead'",
    );
  });

  test('an assessed site never replaces a dead row, though it lands verified', () => {
    // The dead row's url once carried a proof; a choice between search
    // results is not one, so the dead-row floor stays at the postcode tier.
    const dead = existing({
      url: 'https://old-domain.co.uk',
      evidence: 'crn_on_page',
      status: 'dead',
    });
    expect(
      decideWebsite(
        dead,
        proposed({
          url: 'https://new-domain.co.uk',
          evidence: 'assessed',
          source: 'search',
        }),
      ),
    ).toEqual({ action: 'keep' });
    expect(
      decideWebsite(
        dead,
        proposed({
          url: 'https://new-domain.co.uk',
          evidence: 'postcode_on_page',
          source: 'search',
        }),
      ),
    ).toEqual({ action: 'update' });
    // The SQL floor is the postcode tier's confidence, above assessed's.
    expect(upgradeOnlyPredicateSql()).toContain(
      `status = 'dead' AND excluded.confidence >= ${evidenceConfidence('postcode_on_page')})`,
    );
    expect(evidenceConfidence('assessed')).toBeLessThan(
      evidenceConfidence('postcode_on_page'),
    );
  });

  test('a reviewed site never replaces a dead row either', () => {
    const dead = existing({
      url: 'https://old-domain.co.uk',
      evidence: 'crn_on_page',
      status: 'dead',
    });
    expect(
      decideWebsite(
        dead,
        proposed({
          url: 'https://new-domain.co.uk',
          evidence: 'reviewed',
          source: 'search',
        }),
      ),
    ).toEqual({ action: 'keep' });
    // Its stored confidence stays under the SQL floor too.
    expect(evidenceConfidence('reviewed')).toBeLessThan(
      evidenceConfidence('postcode_on_page'),
    );
  });

  test('a reviewed site does not replace a dead assessed row, though it outranks the tier', () => {
    // The ladder alone would let it: the hold comes before the ladder.
    const dead = existing({
      url: 'https://old-domain.co.uk',
      evidence: 'assessed',
      status: 'dead',
      source: 'search',
    });
    expect(
      decideWebsite(
        dead,
        proposed({
          url: 'https://new-domain.co.uk',
          evidence: 'reviewed',
          source: 'search',
        }),
      ),
    ).toEqual({ action: 'keep' });
  });

  test('no site chosen without a proof replaces a dead row, whatever tier the row holds', () => {
    const tiers: WebsiteEvidence[] = [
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
    ];
    for (const chosen of CHOSEN_EVIDENCE) {
      for (const evidence of tiers) {
        // The row's own source revising it, and another one.
        for (const source of ['search', 'cqc']) {
          expect(
            decideWebsite(
              existing({
                url: 'https://old-domain.co.uk',
                evidence,
                status: 'dead',
                source: 'search',
              }),
              proposed({
                url: 'https://new-domain.co.uk',
                evidence: chosen,
                source,
              }),
            ),
          ).toEqual({ action: 'keep' });
        }
      }
    }
  });

  test('the hold is on a dead row and another address only', () => {
    const row = (over: Partial<ExistingWebsite>) =>
      existing({
        url: 'https://old-domain.co.uk',
        evidence: 'assessed',
        source: 'search',
        ...over,
      });
    const reviewed = (url: string) =>
      proposed({ url, evidence: 'reviewed', source: 'search' });
    // A live row is outranked as the ladder says.
    expect(
      decideWebsite(row({}), reviewed('https://new-domain.co.uk')),
    ).toEqual({ action: 'update' });
    // The dead row's own site is no other address.
    expect(
      decideWebsite(
        row({ status: 'dead' }),
        reviewed('https://www.old-domain.co.uk'),
      ),
    ).toEqual({ action: 'update' });
  });

  test('a tier that does not land verified is still decided on the ladder for a dead row', () => {
    // A registry revising the address of its own dead unconfirmed row: the
    // correction a hold on every weak tier would freeze out.
    expect(
      decideWebsite(
        existing({
          url: 'https://old-domain.co.uk',
          evidence: 'registry_unconfirmed',
          status: 'dead',
          source: 'cqc',
        }),
        proposed({
          url: 'https://new-domain.co.uk',
          evidence: 'registry_unconfirmed',
          source: 'cqc',
        }),
      ),
    ).toEqual({ action: 'update' });
    expect(
      decideWebsite(
        existing({
          url: 'https://old-domain.co.uk',
          evidence: 'domain_similarity',
          status: 'dead',
        }),
        proposed({
          url: 'https://new-domain.co.uk',
          evidence: 'llm_adjudicated',
        }),
      ),
    ).toEqual({ action: 'update' });
  });

  test('the SQL guard holds the same sites off a dead row, by their confidence', () => {
    // Stricter than the decision, as the pin clause is: the address compared exactly.
    expect(upgradeOnlyPredicateSql()).toEndWith(
      " AND (company_websites.status = 'dead' AND excluded.confidence >= 0.75 AND excluded.confidence < 0.85 AND company_websites.url IS DISTINCT FROM excluded.url) IS NOT TRUE",
    );
    // The band is exactly the chosen tiers: no other tier's confidence falls in it.
    const all: WebsiteEvidence[] = [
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
    for (const evidence of all) {
      const confidence = evidenceConfidence(evidence);
      expect(confidence >= 0.75 && confidence < 0.85).toBe(
        CHOSEN_EVIDENCE.has(evidence),
      );
    }
    expect(upgradeOnlyPredicateSql('other_table')).not.toContain(
      'company_websites',
    );
  });
});

describe('registry_confirmed does not freeze a registry correction', () => {
  test('the source that published a confirmed url may still revise it', () => {
    // A provider moves domain while the old one still answers with a page
    // carrying the name, so the sweep has promoted the row. The registry's
    // monthly file now lists the new address. Before the collapse in
    // discoveryRank this compared rank 5 against rank 4 and returned `keep`,
    // making every confirmed row permanently uncorrectable by its own source.
    expect(
      decideWebsite(
        {
          url: 'https://oldhome.co.uk',
          status: 'verified',
          evidence: 'registry_confirmed',
          source: 'cqc',
        },
        {
          url: 'https://newhome-care.co.uk',
          evidence: 'registry',
          source: 'cqc',
        },
      ),
    ).toEqual({ action: 'update' });
  });

  test('a DIFFERENT source still cannot overwrite a confirmed url', () => {
    expect(
      decideWebsite(
        {
          url: 'https://oldhome.co.uk',
          status: 'verified',
          evidence: 'registry_confirmed',
          source: 'cqc',
        },
        {
          url: 'https://other.co.uk',
          evidence: 'registry',
          source: 'wikidata',
        },
      ),
    ).toEqual({ action: 'conflict' });
  });

  test('crn_on_page still outranks a registry proposal', () => {
    expect(
      decideWebsite(
        {
          url: 'https://a.co.uk',
          status: 'verified',
          evidence: 'crn_on_page',
          source: 'cqc',
        },
        { url: 'https://b.co.uk', evidence: 'registry', source: 'cqc' },
      ),
    ).toEqual({ action: 'keep' });
  });
});

describe('upgradeOnlyPredicateSql agrees with decideWebsite', () => {
  test('collapses registry_confirmed the same way discoveryRank does', () => {
    // The in-process fix landed without this, so decideWebsite said `update`
    // and the database then discarded the write: 0.970 is neither below nor
    // equal to the registry proposal's 0.950. The correction was dropped on
    // every monthly import, reported only as a generic rejected-row count.
    const predicate = upgradeOnlyPredicateSql();
    expect(predicate).toContain("evidence = 'registry_confirmed'");
    expect(predicate).toContain('0.95');
  });

  test('still refuses a weaker proposal against a plain registry row', () => {
    // The collapse must not become a general loosening: only the confirmed
    // rung is rewritten, everything else compares its own confidence.
    expect(
      decideWebsite(
        {
          url: 'https://a.co.uk',
          status: 'verified',
          evidence: 'registry',
          source: 'cqc',
        },
        {
          url: 'https://b.co.uk',
          evidence: 'registry_unconfirmed',
          source: 'wikidata',
        },
      ),
    ).toEqual({ action: 'keep' });
  });
});

describe('an address the owner pinned', () => {
  const ELSEWHERE = 'https://elsewhere.co.uk';
  const pinned = (over: Partial<ExistingWebsite> = {}) =>
    existing({ pinned: true, ...over });

  test('is not moved by its own register revising its address', () => {
    // The register lists what it always listed; the owner moved the row since.
    expect(decideWebsite(pinned(), proposed({ url: ELSEWHERE }))).toEqual({
      action: 'keep',
    });
    // Without the pin, the same proposal is the register correcting itself.
    expect(decideWebsite(existing(), proposed({ url: ELSEWHERE }))).toEqual({
      action: 'update',
    });
  });

  test('nor by a stronger tier found at another site', () => {
    expect(
      decideWebsite(
        pinned({ evidence: 'registry_unconfirmed', status: 'candidate' }),
        proposed({ url: ELSEWHERE, evidence: 'crn_on_page' }),
      ),
    ).toEqual({ action: 'keep' });
  });

  test('nor once it has gone dead', () => {
    expect(
      decideWebsite(pinned({ status: 'dead' }), proposed({ url: ELSEWHERE })),
    ).toEqual({ action: 'keep' });
  });

  test('is no conflict to report: a second register naming another site is kept out quietly', () => {
    expect(
      decideWebsite(pinned(), proposed({ url: ELSEWHERE, source: 'wikidata' })),
    ).toEqual({ action: 'keep' });
    expect(
      decideWebsite(
        pinned({ evidence: 'manual' }),
        proposed({ url: ELSEWHERE }),
      ),
    ).toEqual({ action: 'keep' });
  });

  test('still takes a finding about its own site through the ladder', () => {
    const unconfirmed = pinned({
      evidence: 'registry_unconfirmed',
      status: 'candidate',
    });
    expect(decideWebsite(unconfirmed, proposed())).toEqual({
      action: 'update',
    });
    // The same site without its www is the same site.
    expect(
      decideWebsite(unconfirmed, proposed({ url: 'https://example.co.uk' })),
    ).toEqual({ action: 'update' });
    expect(decideWebsite(pinned(), proposed())).toEqual({ action: 'keep' });
  });

  test('a pin on a row that holds no address pins nothing', () => {
    expect(
      decideWebsite(
        pinned({ url: null, status: 'none', evidence: 'none' }),
        proposed({ url: ELSEWHERE }),
      ),
    ).toEqual({ action: 'update' });
  });

  test('the SQL guard takes a write to a pinned row only at the address it holds', () => {
    // Stricter than the decision: the exact stored address, which is what the importer sends.
    expect(upgradeOnlyPredicateSql()).toContain(
      ' AND (company_websites.url_pinned_at IS NULL OR company_websites.url IS NULL OR company_websites.url = excluded.url) AND (',
    );
  });
});
