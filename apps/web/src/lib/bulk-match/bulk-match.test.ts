import { describe, expect, test } from 'bun:test';

import { parseHmrcName, squashForComparison } from '../hmrc-ch/pipeline.ts';
import type { BacklogEntry } from './backlog-index.ts';
import { buildBacklogIndex, matchSnapshotCompany } from './backlog-index.ts';
import { pickForOrg } from './pick-candidate.ts';
import {
  isSnapshotActive,
  type SnapshotCompany,
  snapshotRowToCompany,
} from './snapshot-row.ts';
import {
  linkedSnapshotNames,
  monthStartSnapshotNames,
  snapshotUrlCandidates,
} from './snapshot-url.ts';
import { verifyAgainstLive } from './verify-live.ts';

const entry = (org: string, over: Partial<BacklogEntry> = {}): BacklogEntry => {
  const { parsedLegal: legal, companyNumberHint } = parseHmrcName(org);
  return {
    organisationName: org,
    legal,
    squash: squashForComparison(legal),
    registerNumber: companyNumberHint,
    townCity: null,
    county: null,
    ...over,
  };
};

const company = (over: Partial<SnapshotCompany> = {}): SnapshotCompany => ({
  companyNumber: '08065565',
  name: 'J S B HAULAGE LIMITED',
  status: 'Active',
  postTown: 'DUMFRIES',
  county: null,
  previousNames: [],
  ...over,
});

describe('snapshotRowToCompany', () => {
  test('maps the columns and collects previous names', () => {
    const c = snapshotRowToCompany({
      CompanyName: 'ACME TRADING LIMITED',
      CompanyNumber: '01234567',
      CompanyStatus: 'Active',
      'RegAddress.PostTown': 'LEEDS',
      'RegAddress.County': 'WEST YORKSHIRE',
      'PreviousName_1.CompanyName': 'ACME WIDGETS LIMITED',
      'PreviousName_2.CompanyName': '',
      'PreviousName_3.CompanyName': 'ACME HOLDINGS LIMITED',
    });
    expect(c).toEqual({
      companyNumber: '01234567',
      name: 'ACME TRADING LIMITED',
      status: 'Active',
      postTown: 'LEEDS',
      county: 'WEST YORKSHIRE',
      previousNames: ['ACME WIDGETS LIMITED', 'ACME HOLDINGS LIMITED'],
    });
  });

  test('rows without name or number are unusable', () => {
    expect(snapshotRowToCompany({ CompanyName: 'X' })).toBeNull();
    expect(snapshotRowToCompany({ CompanyNumber: '123' })).toBeNull();
  });

  test('isSnapshotActive covers strike-off proposals, not liquidation', () => {
    expect(isSnapshotActive('Active')).toBe(true);
    expect(isSnapshotActive('Active - Proposal to Strike off')).toBe(true);
    expect(isSnapshotActive('Liquidation')).toBe(false);
    expect(isSnapshotActive('')).toBe(false);
  });
});

describe('matchSnapshotCompany — exact/squash path', () => {
  test('byte-equal name hits Tier A; punctuation variant hits Tier A2', () => {
    const index = buildBacklogIndex([
      entry('J S B Haulage Limited'),
      entry('JSB Haulage LTD'),
    ]);
    const hits = matchSnapshotCompany(index, company());
    const tiers = hits
      .map((h) => `${h.entry.organisationName}:${h.tier}`)
      .sort();
    expect(tiers).toEqual(['J S B Haulage Limited:A', 'JSB Haulage LTD:A2']);
  });

  test('unrelated companies produce no hits', () => {
    const index = buildBacklogIndex([entry('JSB Haulage LTD')]);
    const hits = matchSnapshotCompany(
      index,
      company({ name: 'JSB LIMITED', companyNumber: '11758030' }),
    );
    expect(hits).toHaveLength(0);
  });
});

describe('matchSnapshotCompany — previous-name path', () => {
  test('backlog name matching a previous name hits Tier B', () => {
    const index = buildBacklogIndex([entry('Acme Widgets Limited')]);
    const hits = matchSnapshotCompany(
      index,
      company({
        name: 'TOTALLY RENAMED LIMITED',
        previousNames: ['ACME WIDGETS LIMITED'],
      }),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].tier).toBe('B');
    expect(hits[0].score).toBe(0.95);
  });

  test('TRADING AS previous names are excluded, matching the online Tier B', () => {
    const index = buildBacklogIndex([entry('Roosters Piri Piri Limited')]);
    const hits = matchSnapshotCompany(
      index,
      company({
        name: 'A CLASS FOOD LIMITED',
        previousNames: ['A CLASS FOOD TRADING AS ROOSTERS PIRI PIRI LIMITED'],
      }),
    );
    // The squash index may pre-fetch, but matchTierB's exclusion drops it.
    expect(hits).toHaveLength(0);
  });
});

describe('matchSnapshotCompany — fuzzy path gates', () => {
  const typoEntry = entry('Madani Food Products Ltd', {
    townCity: 'Leicester',
    county: null,
  });

  test('typo match requires locality corroboration', () => {
    const index = buildBacklogIndex([typoEntry]);
    const withLocality = matchSnapshotCompany(
      index,
      company({ name: 'MADNI FOOD PRODUCTS LTD', postTown: 'Leicester' }),
    );
    expect(withLocality).toHaveLength(1);
    expect(withLocality[0].tier).toBe('D');

    const wrongTown = matchSnapshotCompany(
      index,
      company({ name: 'MADNI FOOD PRODUCTS LTD', postTown: 'Manchester' }),
    );
    expect(wrongTown).toHaveLength(0);
  });

  test('inactive companies never fuzzy-match', () => {
    const index = buildBacklogIndex([typoEntry]);
    const hits = matchSnapshotCompany(
      index,
      company({
        name: 'MADNI FOOD PRODUCTS LTD',
        postTown: 'Leicester',
        status: 'Liquidation',
      }),
    );
    expect(hits).toHaveLength(0);
  });
});

describe('pickForOrg', () => {
  const org = entry('Acme Trading Limited', { townCity: 'Leeds' });

  const hit = (
    tier: 'A' | 'A2' | 'B' | 'D',
    over: Partial<SnapshotCompany> = {},
    score = 1,
  ) => ({
    entry: org,
    company: company(over),
    tier,
    score,
  });

  test('strongest tier wins', () => {
    const out = pickForOrg(
      [
        hit('B', { companyNumber: '1' }, 0.95),
        hit('A2', { companyNumber: '2' }, 0.98),
      ],
      'Leeds',
      null,
    );
    expect(out.kind).toBe('picked');
    if (out.kind !== 'picked') return;
    expect(out.hit.company.companyNumber).toBe('2');
  });

  test('active beats inactive within a tier', () => {
    const out = pickForOrg(
      [
        hit('A2', { companyNumber: '1', status: 'Liquidation' }, 0.98),
        hit('A2', { companyNumber: '2', status: 'Active' }, 0.98),
      ],
      null,
      null,
    );
    expect(out.kind).toBe('picked');
    if (out.kind !== 'picked') return;
    expect(out.hit.company.companyNumber).toBe('2');
  });

  test('same company via name + previous name dedupes to one hit', () => {
    const out = pickForOrg(
      [
        hit('A2', { companyNumber: '1' }, 0.98),
        hit('A2', { companyNumber: '1' }, 0.98),
      ],
      null,
      null,
    );
    expect(out.kind).toBe('picked');
  });

  test('two same-tier candidates split by locality tiebreak', () => {
    const out = pickForOrg(
      [
        hit('A2', { companyNumber: '1', postTown: 'LEEDS' }, 0.98),
        hit('A2', { companyNumber: '2', postTown: 'GLASGOW' }, 0.98),
      ],
      'Leeds',
      null,
    );
    expect(out.kind).toBe('picked');
    if (out.kind !== 'picked') return;
    expect(out.hit.company.companyNumber).toBe('1');
  });

  test('unresolvable ambiguity fails closed', () => {
    const out = pickForOrg(
      [
        hit('A2', { companyNumber: '1', postTown: 'HULL' }, 0.98),
        hit('A2', { companyNumber: '2', postTown: 'YORK' }, 0.98),
      ],
      'Leeds',
      null,
    );
    expect(out.kind).toBe('tied');
  });
});

describe('legal designations in long form', () => {
  test('Fortnum & Mason Plc is found under FORTNUM & MASON PUBLIC LIMITED COMPANY', () => {
    const index = buildBacklogIndex([
      entry('Fortnum & Mason Plc', { townCity: 'London' }),
    ]);
    const hits = matchSnapshotCompany(
      index,
      company({
        companyNumber: '00084909',
        name: 'FORTNUM & MASON PUBLIC LIMITED COMPANY',
        postTown: 'LONDON',
      }),
    );
    expect(hits.map((h) => h.tier)).toEqual(['A']);
  });

  test('Red Loft LLP is not found under the company of the same name', () => {
    const index = buildBacklogIndex([
      entry('Red Loft LLP', { townCity: 'London' }),
    ]);
    const hits = matchSnapshotCompany(
      index,
      company({
        companyNumber: '06509705',
        name: 'RED LOFT LIMITED',
        postTown: 'LONDON',
      }),
    );
    expect(hits).toEqual([]);
  });

  // The company's own name shares the key and states another kind: its previous name still gets its chance.
  test('Galliford Try Plc is found under the previous name of the company since re-registered', () => {
    const index = buildBacklogIndex([
      entry('Galliford Try Plc', { townCity: 'Uxbridge' }),
    ]);
    const hits = matchSnapshotCompany(
      index,
      company({
        companyNumber: '00836539',
        name: 'GALLIFORD TRY LIMITED',
        postTown: 'UXBRIDGE',
        previousNames: [
          'GALLIFORD TRY PLC',
          'GALLIFORD P L C',
          'GALLIFORD BRINDLEY LIMITED',
        ],
      }),
    );
    expect(hits.map((h) => h.tier)).toEqual(['B']);
  });

  // "OTHER PLC" is made up: a previous-name tie is the place's to settle, not the present names'.
  test('Galliford Try Plc picks the re-registered company in its town over a PLC that also held the name', () => {
    const org = entry('Galliford Try Plc', {
      townCity: 'Uxbridge',
      county: 'Middlesex',
    });
    const previousNames = ['GALLIFORD TRY PLC'];
    const out = pickForOrg(
      [
        {
          entry: org,
          company: company({
            companyNumber: '09999999',
            name: 'OTHER PLC',
            postTown: 'YORK',
            previousNames,
          }),
          tier: 'B',
          score: 0.95,
        },
        {
          entry: org,
          company: company({
            companyNumber: '00836539',
            name: 'GALLIFORD TRY LIMITED',
            postTown: 'UXBRIDGE',
            previousNames,
          }),
          tier: 'B',
          score: 0.95,
        },
      ],
      'Uxbridge',
      'Middlesex',
    );
    expect(out.kind).toBe('picked');
    if (out.kind !== 'picked') return;
    expect(out.hit.company.companyNumber).toBe('00836539');
  });

  // The picker's own rule, on two hits of one tier.
  test('Red Loft LLP picks the partnership over the company of the same name and town', () => {
    const org = entry('Red Loft LLP', { townCity: 'London' });
    const out = pickForOrg(
      [
        {
          entry: org,
          company: company({
            companyNumber: '06509705',
            name: 'RED LOFT LIMITED',
            postTown: 'LONDON',
          }),
          tier: 'A',
          score: 1,
        },
        {
          entry: org,
          company: company({
            companyNumber: 'OC301687',
            name: 'RED LOFT LIMITED LIABILITY PARTNERSHIP',
            postTown: 'LONDON',
          }),
          tier: 'A',
          score: 1,
        },
      ],
      'London',
      null,
    );
    expect(out.kind).toBe('picked');
    if (out.kind !== 'picked') return;
    expect(out.hit.company.companyNumber).toBe('OC301687');
  });
});

describe('a register entry that carries a company number', () => {
  // The two companies are real; no register entry is written this way today.
  const numbered = entry('Red Loft LLP (Co Reg: 06509705)', {
    townCity: 'London',
  });
  const limited = company({
    companyNumber: '06509705',
    name: 'RED LOFT LIMITED',
    postTown: 'LONDON',
  });
  const partnership = company({
    companyNumber: 'OC301687',
    name: 'RED LOFT LIMITED LIABILITY PARTNERSHIP',
    postTown: 'LONDON',
  });
  const hitsFor = (companies: SnapshotCompany[]) => {
    const index = buildBacklogIndex([numbered]);
    return companies.flatMap((c) => matchSnapshotCompany(index, c));
  };

  test('the numbered company is found by name whatever designation the entry states', () => {
    expect(hitsFor([limited]).map((h) => h.tier)).toEqual(['A']);
    expect(hitsFor([partnership]).map((h) => h.tier)).toEqual(['A']);
  });

  test('a company with another number still has to be of the kind the entry states', () => {
    expect(hitsFor([{ ...limited, companyNumber: '09999999' }])).toEqual([]);
  });

  test('the numbered company is found under a previous name too', () => {
    const renamed = company({
      companyNumber: '06509705',
      name: 'RL HOLDINGS LIMITED',
      postTown: 'LONDON',
      previousNames: ['RED LOFT LIMITED'],
    });
    expect(hitsFor([renamed]).map((h) => h.tier)).toEqual(['B']);
    expect(hitsFor([{ ...renamed, companyNumber: '09999999' }])).toEqual([]);
  });

  // Before the number was read here, only the partnership was a hit and the entry was joined to it.
  test('number and designation disagreeing in one town decide nothing', () => {
    const out = pickForOrg(hitsFor([limited, partnership]), 'London', null);
    expect(out.kind).toBe('tied');
  });

  test('the place decides between the numbered company and the one of the kind', () => {
    const picked = (companies: SnapshotCompany[]) => {
      const out = pickForOrg(hitsFor(companies), 'London', null);
      return out.kind === 'picked' ? out.hit.company.companyNumber : out.kind;
    };
    expect(picked([limited, { ...partnership, postTown: 'LEEDS' }])).toBe(
      '06509705',
    );
    expect(picked([{ ...limited, postTown: 'LEEDS' }, partnership])).toBe(
      'OC301687',
    );
  });
});

describe('verifyAgainstLive', () => {
  const live = (over: Record<string, unknown> = {}) => ({
    company_number: '06509705',
    company_name: 'RED LOFT LIMITED',
    company_status: 'active',
    registered_office_address: { locality: 'London' },
    ...over,
  });

  test('Fortnum & Mason Plc verifies against the long form at exact', () => {
    const profile = live({
      company_number: '00084909',
      company_name: 'FORTNUM & MASON PUBLIC LIMITED COMPANY',
    });
    expect(
      verifyAgainstLive(entry('Fortnum & Mason Plc'), profile)?.matchMethod,
    ).toBe('exact');
  });

  test('Red Loft LLP does not verify against the company of the same name', () => {
    expect(verifyAgainstLive(entry('Red Loft LLP'), live())).toBeNull();
  });

  // Made-up entry on a real company: the entry's own number says which body it is.
  test('the company whose number the entry gives verifies whatever designation it states', () => {
    const numbered = entry('Red Loft LLP (Co Reg: 06509705)');
    expect(verifyAgainstLive(numbered, live())?.matchMethod).toBe('exact');
    expect(
      verifyAgainstLive(numbered, live({ company_number: '09999999' })),
    ).toBeNull();
  });

  test('Galliford Try Plc verifies on the previous name of the company since re-registered', () => {
    const profile = live({
      company_number: '00836539',
      company_name: 'GALLIFORD TRY LIMITED',
      previous_company_names: [{ name: 'GALLIFORD TRY PLC' }],
    });
    expect(
      verifyAgainstLive(entry('Galliford Try Plc'), profile)?.matchMethod,
    ).toBe('previous_name');
  });

  // Made-up names: a typo is only accepted for an active company in the sponsor's own place.
  test('a near-miss needs an active company in the sponsor’s place', () => {
    const typo = entry('Northgate Bakerry Limited', { townCity: 'Leeds' });
    const bakery = (over: Record<string, unknown> = {}) =>
      live({
        company_number: '00000042',
        company_name: 'NORTHGATE BAKERY LIMITED',
        registered_office_address: { locality: 'Leeds' },
        ...over,
      });
    expect(verifyAgainstLive(typo, bakery())?.matchMethod).toBe('fuzzy_edit');
    expect(
      verifyAgainstLive(typo, bakery({ company_status: 'dissolved' })),
    ).toBeNull();
    expect(
      verifyAgainstLive(
        typo,
        bakery({ registered_office_address: { locality: 'York' } }),
      ),
    ).toBeNull();
  });
});

describe('pickForOrg — active preference crosses tiers (resolver cascade)', () => {
  const org = entry('Acme Care Limited');
  test('an active Tier-B successor beats an inactive Tier-A namesake', () => {
    const out = pickForOrg(
      [
        {
          entry: org,
          company: company({
            companyNumber: '1',
            name: 'ACME CARE LIMITED',
            status: 'Liquidation',
          }),
          tier: 'A',
          score: 1,
        },
        {
          entry: org,
          company: company({
            companyNumber: '2',
            name: 'TOTALLY RENAMED LIMITED',
            status: 'Active',
            previousNames: ['ACME CARE LIMITED'],
          }),
          tier: 'B',
          score: 0.95,
        },
      ],
      null,
      null,
    );
    expect(out.kind).toBe('picked');
    if (out.kind !== 'picked') return;
    expect(out.hit.company.companyNumber).toBe('2');
  });

  test('inactive pool still competes when no hit is active at any tier', () => {
    const out = pickForOrg(
      [
        {
          entry: org,
          company: company({ companyNumber: '1', status: 'Liquidation' }),
          tier: 'A',
          score: 1,
        },
      ],
      null,
      null,
    );
    expect(out.kind).toBe('picked');
  });
});

describe('matchSnapshotCompany — short-squash previous names still reach Tier B', () => {
  test('prev name sharing a sub-minimum squash with the current name is not dropped', () => {
    const shortEntry = entry('S K Ltd');
    const index = buildBacklogIndex([shortEntry]);
    const hits = matchSnapshotCompany(
      index,
      company({
        name: 'S.K. LIMITED', // Tier A fails (dots), A2 fails (squash "SK" < 3)
        previousNames: ['S K LIMITED'], // matchTierB exact-normalised hit
      }),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].tier).toBe('B');
  });
});

const chUrl = (name: string) =>
  `https://download.companieshouse.gov.uk/${name}`;

// The download page's markup for the one-file snapshot and a part file.
const DEC_2026_PAGE = [
  '<ul><li><a href="BasicCompanyDataAsOneFile-2026-12-04.zip">BasicCompanyDataAsOneFile-2026-12-04.zip  (470Mb)</a></li></ul>',
  '<li><a href="BasicCompanyData-2026-12-04-part1_7.zip">BasicCompanyData-2026-12-04-part1_7.zip  (69Mb)</a></li>',
].join('\n');

describe('snapshotUrlCandidates', () => {
  test('December 2026: the linked 12-04 file is tried before the -01 guesses that returned 404', () => {
    expect(
      snapshotUrlCandidates(new Date('2026-12-04T08:01:28Z'), DEC_2026_PAGE),
    ).toEqual([
      chUrl('BasicCompanyDataAsOneFile-2026-12-04.zip'),
      chUrl('BasicCompanyDataAsOneFile-2026-12-01.zip'),
      chUrl('BasicCompanyDataAsOneFile-2026-11-01.zip'),
    ]);
  });

  test('without the page, only the month-start guesses are tried', () => {
    expect(
      snapshotUrlCandidates(new Date('2026-12-04T08:01:28Z'), null),
    ).toEqual([
      chUrl('BasicCompanyDataAsOneFile-2026-12-01.zip'),
      chUrl('BasicCompanyDataAsOneFile-2026-11-01.zip'),
    ]);
  });

  test('a linked file that matches a guess is tried once', () => {
    const page = '<a href="BasicCompanyDataAsOneFile-2026-11-01.zip">';
    expect(
      snapshotUrlCandidates(new Date('2026-11-03T19:35:42Z'), page),
    ).toEqual([
      chUrl('BasicCompanyDataAsOneFile-2026-11-01.zip'),
      chUrl('BasicCompanyDataAsOneFile-2026-10-01.zip'),
    ]);
  });

  test('an older linked file is tried after a newer month-start name', () => {
    // On 4 Dec 2026 the page changed 14 minutes after the new zip did.
    const page = '<a href="BasicCompanyDataAsOneFile-2026-11-01.zip">';
    expect(
      snapshotUrlCandidates(new Date('2026-12-04T06:20:00Z'), page),
    ).toEqual([
      chUrl('BasicCompanyDataAsOneFile-2026-12-01.zip'),
      chUrl('BasicCompanyDataAsOneFile-2026-11-01.zip'),
    ]);
  });
});

describe('monthStartSnapshotNames', () => {
  test('January falls back to the previous December', () => {
    expect(monthStartSnapshotNames(new Date('2027-01-03T12:19:00Z'))).toEqual([
      'BasicCompanyDataAsOneFile-2027-01-01.zip',
      'BasicCompanyDataAsOneFile-2026-12-01.zip',
    ]);
  });
});

describe('linkedSnapshotNames', () => {
  test('skips the part files and repeats, newest first', () => {
    const page = `BasicCompanyDataAsOneFile-2026-11-01.zip\n${DEC_2026_PAGE}`;
    expect(linkedSnapshotNames(page)).toEqual([
      'BasicCompanyDataAsOneFile-2026-12-04.zip',
      'BasicCompanyDataAsOneFile-2026-11-01.zip',
    ]);
  });

  test('a page without a snapshot link yields nothing', () => {
    expect(linkedSnapshotNames('<p>Service unavailable</p>')).toEqual([]);
  });
});
