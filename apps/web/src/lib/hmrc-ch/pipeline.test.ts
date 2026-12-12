import { describe, expect, test } from 'bun:test';

import {
  type CHCandidate,
  isInexactOtherKind,
  matchesHmrcLocality,
  matchTierA,
  matchTierASquash,
  matchTierB,
  matchTierC,
  matchTierD,
  normaliseForComparison,
  normaliseSearchQuery,
  ofRegisterKind,
  parseHmrcName,
  pickCandidate,
  registerNameFor,
  type ScoredCandidate,
  TIER_A2_SCORE,
} from './pipeline';

/** All example names below are real HMRC register / CH entries from the
 *  2026-07 no_match diagnostic (docs/hmrc-ch-mapping-fix.md). */

const cand = (name: string, over: Partial<CHCandidate> = {}): CHCandidate => ({
  company_number: '12345678',
  company_name: name,
  company_status: 'active',
  previous_company_names: null,
  locality: null,
  region: null,
  ...over,
});

describe('parseHmrcName — existing forms still parse', () => {
  test('T/A splits legal and trading', () => {
    const p = parseHmrcName('AL AMANA LTD T/A GREEN LEAF');
    expect(p.parsedLegal).toBe('AL AMANA LTD');
    expect(p.parsedTrading).toBe('GREEN LEAF');
  });

  test('Trading name of is inverted', () => {
    const p = parseHmrcName('Green Leaf trading name of AL AMANA LTD');
    expect(p.parsedLegal).toBe('AL AMANA LTD');
    expect(p.parsedTrading).toBe('Green Leaf');
  });

  test('branch suffix strips', () => {
    const p = parseHmrcName('ABN AMRO Bank N.V. UK Branch');
    expect(p.parsedLegal).toBe('ABN AMRO Bank N.V.');
  });
});

describe('parseHmrcName — T/A variants', () => {
  test('T/As', () => {
    const p = parseHmrcName('IKM Holdings Ltd. T/As German Doner Kabab');
    expect(p.parsedLegal).toBe('IKM Holdings Ltd.');
    expect(p.parsedTrading).toBe('German Doner Kabab');
  });

  test('T/ As (space after slash)', () => {
    const p = parseHmrcName('Rift Solutions Ltd T/ As Caremark (Leeds)');
    expect(p.parsedLegal).toBe('Rift Solutions Ltd');
    expect(p.parsedTrading).toBe('Caremark (Leeds)');
  });

  test('t/as lowercase', () => {
    const p = parseHmrcName('Hammersmith and Chiswick Landscapes Ltd t/as HCL');
    expect(p.parsedLegal).toBe('Hammersmith and Chiswick Landscapes Ltd');
    expect(p.parsedTrading).toBe('HCL');
  });

  test('bare TA after corporate suffix', () => {
    const p = parseHmrcName('MAHARANIS OF DEEPING LTD TA MAHARANIS');
    expect(p.parsedLegal).toBe('MAHARANIS OF DEEPING LTD');
    expect(p.parsedTrading).toBe('MAHARANIS');
  });

  test('bare TA after LIMITED', () => {
    const p = parseHmrcName('THE NAZ 2020 LIMITED TA The Naz Indian Cuisine');
    expect(p.parsedLegal).toBe('THE NAZ 2020 LIMITED');
    expect(p.parsedTrading).toBe('The Naz Indian Cuisine');
  });

  test('bare TA without a suffix anchor does NOT split', () => {
    // "TA" mid-name with no preceding corporate suffix must stay intact.
    const p = parseHmrcName('Casa Ta Lounge');
    expect(p.parsedLegal).toBe('Casa Ta Lounge');
    expect(p.parsedTrading).toBeNull();
  });

  test('parenthesised (T/A …) tail', () => {
    const p = parseHmrcName(
      'NKD Rathnam Trading Ltd (T/A Chorley Old Road Convenience Store)',
    );
    expect(p.parsedLegal).toBe('NKD Rathnam Trading Ltd');
    expect(p.parsedTrading).toBe('Chorley Old Road Convenience Store');
  });

  test('parenthesised (Trading as …) tail', () => {
    const p = parseHmrcName('Food is Good Limited (Trading as Subway)');
    expect(p.parsedLegal).toBe('Food is Good Limited');
    expect(p.parsedTrading).toBe('Subway');
  });

  test('parenthesised lowercase (t/a …) tail', () => {
    const p = parseHmrcName('TE Digital Limited (t/a ThirdEye Consulting)');
    expect(p.parsedLegal).toBe('TE Digital Limited');
    expect(p.parsedTrading).toBe('ThirdEye Consulting');
  });
});

describe('parseHmrcName — C/O tails and whitespace', () => {
  test('C/O tail is dropped from the legal candidate', () => {
    const p = parseHmrcName(
      'Together at Home Ltd C/O Visiting Angels Home Care',
    );
    expect(p.parsedLegal).toBe('Together at Home Ltd');
    expect(p.parsedTrading).toBeNull();
  });

  test('internal double spaces collapse', () => {
    const p = parseHmrcName('AV RETAILS LTD T/A  PREMIER');
    expect(p.parsedLegal).toBe('AV RETAILS LTD');
    expect(p.parsedTrading).toBe('PREMIER');
  });
});

describe('parseHmrcName — embedded company-number hints', () => {
  test('(Co Reg: NNNNNNNN) extracts and strips', () => {
    const p = parseHmrcName('JIREH HOMECARE LIMITED (Co Reg: 10843126)');
    expect(p.companyNumberHint).toBe('10843126');
    expect(p.parsedLegal).toBe('JIREH HOMECARE LIMITED');
  });

  test('bare trailing 8-digit number extracts and strips', () => {
    const p = parseHmrcName('SS Creative Solutions UK Ltd 15462184');
    expect(p.companyNumberHint).toBe('15462184');
    expect(p.parsedLegal).toBe('SS Creative Solutions UK Ltd');
  });

  test('prefixed numbers (SC/NI) are kept verbatim', () => {
    const p = parseHmrcName('Some Scottish Firm Ltd (Company No. SC614841)');
    expect(p.companyNumberHint).toBe('SC614841');
  });

  test('short numeric parens numbers are zero-padded to 8', () => {
    const p = parseHmrcName('Old Firm Ltd (Co Reg 521245)');
    expect(p.companyNumberHint).toBe('00521245');
  });

  test('short digit runs in names are NOT hints', () => {
    expect(parseHmrcName('MASALA 910 LIMITED').companyNumberHint).toBeNull();
    expect(
      parseHmrcName('THE NAZ 2020 LIMITED TA The Naz Indian Cuisine')
        .companyNumberHint,
    ).toBeNull();
  });
});

describe('normaliseForComparison', () => {
  test('collapses internal whitespace', () => {
    expect(normaliseForComparison('DUMFRIES  FREIGHT LTD')).toBe(
      'DUMFRIES FREIGHT',
    );
  });

  test('folds curly quotes to ASCII apostrophes', () => {
    expect(normaliseForComparison('Brundle’s Transport Ltd')).toBe(
      "BRUNDLE'S TRANSPORT",
    );
  });
});

describe('squashForComparison + matchTierASquash', () => {
  const pairs: [string, string][] = [
    ['Invacare UK Ltd', 'INVACARE (UK) LIMITED'],
    ['JSB Haulage LTD', 'J S B HAULAGE LIMITED'],
    [
      "Miss Millie's Fried Chicken Limited",
      'MISS MILLIES FRIED CHICKEN LIMITED',
    ],
    ['Carel UK Limited', 'CAREL U.K. LTD.'],
    ['Leaf.fm, ltd', 'LEAF.FM LTD'],
    ['Hudl UK Limited', 'HUDL UK, LIMITED'],
    ['Egger UK Limited', 'EGGER (UK) LIMITED'],
    ['Apps IT Limited', 'APPS I.T. LIMITED'],
    ['dailycare4u (Telford) Ltd', 'DAILY CARE 4 U (TELFORD) LTD'],
    ['Takeuchi Mfg UK Ltd', 'TAKEUCHI MFG. (U.K.) LIMITED'],
    ['Brundle’s Ltd', 'BRUNDLES LTD'],
    ['OS Comms Limited', 'O.S. COMMS LIMITED'],
  ];

  for (const [hmrc, ch] of pairs) {
    test(`"${hmrc}" ≡ "${ch}"`, () => {
      expect(matchTierASquash(hmrc, cand(ch))).toBe(TIER_A2_SCORE);
    });
  }

  test('different companies do not squash-match', () => {
    expect(
      matchTierASquash('Carel UK Limited', cand('CARELIDE UK LIMITED')),
    ).toBeNull();
    expect(
      matchTierASquash(
        'Invacare UK Ltd',
        cand('INVACARE UK OPERATIONS LIMITED'),
      ),
    ).toBeNull();
  });

  test('degenerate squashes (below minimum length) never match', () => {
    // Both sides squash to short/empty keys — must not claim equality.
    expect(matchTierASquash('& Ltd', cand('- LIMITED'))).toBeNull();
  });

  test('squash does not fire where Tier A already matches byte-equal names', () => {
    const c = cand('DUMFRIES FREIGHT LIMITED');
    expect(matchTierA('DUMFRIES FREIGHT LTD', c)).toBe(1.0);
  });
});

describe('matchTierD — squashed edit distance', () => {
  test('single transposition: LLYODS → LLOYDS', () => {
    expect(
      matchTierD('JS Llyods Pharma Ltd', cand('JS LLOYDS PHARMA LTD')),
    ).toBe(0.9);
  });

  test('single omission: MADANI → MADNI', () => {
    expect(
      matchTierD('Madani Food Products Ltd', cand('MADNI FOOD PRODUCTS LTD')),
    ).toBe(0.9);
  });

  test('typo suffix: LIMTIED → LIMITED (suffix not stripped, distance-matched)', () => {
    expect(matchTierD('Masala 910 Limtied', cand('MASALA 910 LIMITED'))).toBe(
      0.9,
    );
  });

  test('two edits allowed only on long names', () => {
    expect(
      matchTierD(
        'INEOS Chemical Grangemouth Ltd',
        cand('INEOS CHEMICALS GRANGEMOUTH LIMITED'),
      ),
    ).toBe(0.9);
    // Long name (≥16 squashed), two edits → 0.88.
    expect(
      matchTierD(
        'Dans News & Supermarkets Limited',
        cand('DAN NEWS & SUPERMARKET LIMITED'),
      ),
    ).toBe(0.88);
  });

  test('short names never fuzzy-match', () => {
    expect(matchTierD('BOBA TRA LTD', cand('BOBA TEA LTD'))).toBeNull();
  });

  test('distance beyond the cap rejects', () => {
    expect(
      matchTierD('Kabana Takeaway Ltd', cand('CABANA TAKEAWAYS UK LTD')),
    ).toBeNull();
  });

  test('squash-equal pairs are Tier A2 territory, not Tier D', () => {
    expect(
      matchTierD('Invacare UK Ltd', cand('INVACARE (UK) LIMITED')),
    ).toBeNull();
  });
});

describe('matchesHmrcLocality', () => {
  test('locality vs town, case-insensitive', () => {
    expect(
      matchesHmrcLocality(
        cand('X', { locality: 'Immingham' }),
        'IMMINGHAM',
        null,
      ),
    ).toBe(true);
  });

  test('region vs county', () => {
    expect(
      matchesHmrcLocality(cand('X', { region: 'Kent' }), null, 'kent'),
    ).toBe(true);
  });

  test('no candidate geography → false', () => {
    expect(matchesHmrcLocality(cand('X'), 'LONDON', 'LONDON')).toBe(false);
  });

  test('no HMRC geography → false', () => {
    expect(
      matchesHmrcLocality(cand('X', { locality: 'London' }), null, null),
    ).toBe(false);
  });
});

describe('normaliseSearchQuery', () => {
  test('strips punctuation CH search chokes on', () => {
    expect(normaliseSearchQuery('Leaf.fm, ltd')).toBe('Leaf fm ltd');
    expect(normaliseSearchQuery('Landis+Gyr Metering Solutions Limited')).toBe(
      'Landis Gyr Metering Solutions Limited',
    );
  });

  test('folds smart quotes', () => {
    expect(normaliseSearchQuery('Brundle’s Ltd')).toBe("Brundle's Ltd");
  });

  test('drops mojibake bytes to spaces and collapses', () => {
    expect(normaliseSearchQuery('Bobbyâ??s Newsagent Limited')).toBe(
      'Bobbya s Newsagent Limited',
    );
  });

  test('accent-folds to ASCII', () => {
    expect(normaliseSearchQuery('Café Rouge Limited')).toBe(
      'Cafe Rouge Limited',
    );
  });
});

describe('parseHmrcName — trailing numbers are only hints after a corporate suffix', () => {
  test('digit-ending names without a suffix are never truncated', () => {
    const p = parseHmrcName('PIZZA 20202020');
    expect(p.companyNumberHint).toBeNull();
    expect(p.parsedLegal).toBe('PIZZA 20202020');
  });

  test('suffix-anchored trailing number keeps the suffix in the legal name', () => {
    const p = parseHmrcName('SS Creative Solutions UK Ltd 15462184');
    expect(p.companyNumberHint).toBe('15462184');
    expect(p.parsedLegal).toBe('SS Creative Solutions UK Ltd');
  });
});

describe('legal designations — long and short forms are one', () => {
  // Unmapped from April to December 2026: every tier rejected the right company over the designation's form.
  test('Fortnum & Mason Plc is FORTNUM & MASON PUBLIC LIMITED COMPANY', () => {
    expect(
      matchTierA(
        'Fortnum & Mason Plc',
        cand('FORTNUM & MASON PUBLIC LIMITED COMPANY'),
      ),
    ).toBe(1.0);
  });

  const exact: [string, string][] = [
    ['Halma Plc', 'HALMA PUBLIC LIMITED COMPANY'],
    ['Millcroft Services Plc', 'MILLCROFT SERVICES P.L.C.'],
    ['Garrigues UK LLP', 'GARRIGUES UK LIMITED LIABILITY PARTNERSHIP'],
    ['Wern Vets Ltd', 'WERN VETS CYF'],
    ['Nant-y-Foel cyf', 'NANT-Y-FOEL CYFYNGEDIG'],
    ['Oxford Downs Cricket Club', 'OXFORD DOWNS CRICKET CLUB CIC'],
    [
      "Birmingham Children's Trust",
      "BIRMINGHAM CHILDREN'S TRUST COMMUNITY INTEREST COMPANY",
    ],
  ];
  for (const [hmrc, ch] of exact) {
    test(`"${hmrc}" = "${ch}"`, () => {
      expect(matchTierA(hmrc, cand(ch))).toBe(1.0);
    });
  }

  const squashed: [string, string][] = [
    ['FW Thorpe', 'F.W. THORPE PUBLIC LIMITED COMPANY'],
    ['Livewell Southwest (CIC)', 'LIVEWELL SOUTHWEST CIC'],
    ['Corilla Plastics (Bridgend Ltd)', 'CORILLA PLASTICS (BRIDGEND) LIMITED'],
    // Initials are not cut out of longer ones: both sides keep "RLLP".
    ['Vinson & Elkins RLLP', 'VINSON & ELKINS R.L.L.P.'],
  ];
  for (const [hmrc, ch] of squashed) {
    test(`"${hmrc}" ≡ "${ch}"`, () => {
      expect(matchTierASquash(hmrc, cand(ch))).toBe(TIER_A2_SCORE);
    });
  }

  // The register entry is made up; the previous name is the company's own.
  test('a previous name is compared without its designation too', () => {
    expect(
      matchTierB(
        'Prudential Corporation Plc',
        cand('PRUDENTIAL PUBLIC LIMITED COMPANY', {
          previous_company_names: [
            'PRUDENTIAL CORPORATION PUBLIC LIMITED COMPANY',
          ],
        }),
      ),
    ).toBe(0.95);
  });

  // The register spelling is made up: a real name with its "and" written "&".
  test('token similarity does not count the words of a long form', () => {
    expect(
      matchTierC(
        'James Fisher & Sons plc',
        cand('JAMES FISHER AND SONS PUBLIC LIMITED COMPANY'),
      ),
    ).toBe(1);
  });

  // Firms named as an LLP sat on a same-named company until December 2026.
  test('names that state different kinds of body are not one name', () => {
    for (const [hmrc, ch] of [
      ['Red Loft LLP', 'RED LOFT LIMITED'],
      ['Macfarlanes LLP', 'MACFARLANES LIMITED'],
      ['Interneuron CIC', 'INTERNEURON LIMITED'],
    ]) {
      expect(matchTierA(hmrc, cand(ch))).toBeNull();
      expect(matchTierASquash(hmrc, cand(ch))).toBeNull();
      // An equal key is the squash tier's to claim or decline, never a near-miss.
      expect(matchTierD(hmrc, cand(ch))).toBeNull();
    }
  });

  // The register typed an "l" for the "I" and wrote "Limited" for the PLC.
  test('a near-miss does not read the kind either', () => {
    expect(
      matchTierD(
        'Atlantica Sustainable lnfrastructure Limited',
        cand('ATLANTICA SUSTAINABLE INFRASTRUCTURE PLC'),
      ),
    ).toBe(0.9);
  });

  // The squash key folds full-width letters, so the kind is read off the folded name too.
  test('a designation in full-width letters still states its kind', () => {
    expect(
      matchTierASquash('Red Loft ＬＬＰ', cand('RED LOFT LIMITED')),
    ).toBeNull();
    expect(matchTierASquash('Red Loft ＬＬＰ', cand('RED LOFT LLP'))).toBe(
      TIER_A2_SCORE,
    );
  });

  test('a register name that states no kind matches a company of any', () => {
    expect(matchTierA('Red Loft', cand('RED LOFT LIMITED'))).toBe(1.0);
    expect(
      matchTierA('Red Loft', cand('RED LOFT LIMITED LIABILITY PARTNERSHIP')),
    ).toBe(1.0);
  });

  // A charity is registered as "SPECTRA": an unmapped sponsor named as the C.I.C. would have been joined to it.
  test('a register name that states a CIC, PLC or LLP is not a company whose name states none', () => {
    const charity = cand('SPECTRA', { company_status: null });
    expect(matchTierA('Spectra C.I.C.', charity)).toBeNull();
    expect(matchTierASquash('Spectra C.I.C.', charity)).toBeNull();
    expect(matchTierA('Halma Plc', cand('HALMA'))).toBeNull();
    expect(
      matchTierB(
        'Halma Plc',
        cand('OTHER LIMITED', { previous_company_names: ['HALMA'] }),
      ),
    ).toBeNull();
  });

  test('"Limited" may be left off a registered name', () => {
    expect(matchTierA('Spectra Limited', cand('SPECTRA'))).toBe(1.0);
  });

  test('token similarity still carries a name the register gives another kind', () => {
    expect(
      matchTierC('volution Group Limited', cand('VOLUTION GROUP PLC')),
    ).toBe(1);
  });

  // Joined to the holding company this way until December 2026.
  test('a previous name of another kind is another body’s name', () => {
    expect(
      matchTierB(
        'Prudential PLC',
        cand('PRUDENTIAL AFRICA HOLDINGS LIMITED', {
          previous_company_names: [
            'PRUDENTIAL CORPORATION LIMITED',
            'PRUDENTIAL LIMITED',
          ],
        }),
      ),
    ).toBeNull();
  });

  test('a re-registered company is found under its previous name of the register’s kind', () => {
    const company = cand('GALLIFORD TRY LIMITED', {
      previous_company_names: [
        'GALLIFORD TRY PLC',
        'GALLIFORD P L C',
        'GALLIFORD BRINDLEY LIMITED',
      ],
    });
    expect(matchTierA('Galliford Try Plc', company)).toBeNull();
    expect(matchTierB('Galliford Try Plc', company)).toBe(0.95);
  });

  test('another company of the group is still another company', () => {
    const sister = cand('FORTNUM AND MASON (LONDON) LIMITED');
    expect(matchTierA('Fortnum & Mason Plc', sister)).toBeNull();
    expect(matchTierASquash('Fortnum & Mason Plc', sister)).toBeNull();
    expect(matchTierC('Fortnum & Mason Plc', sister)).toBeNull();
  });

  test('"Unlimited" stays part of a name', () => {
    expect(matchTierA('Life Unlimited', cand('LIFE LIMITED'))).toBeNull();
    expect(matchTierASquash('Life Unlimited', cand('LIFE LIMITED'))).toBeNull();
  });

  test('only the designation that ends a name comes off', () => {
    expect(normaliseForComparison('DNIPRO UK LTD LIMITED')).toBe(
      'DNIPRO UK LTD',
    );
  });
});

describe('ofRegisterKind', () => {
  const scored = (
    name: string,
    companyNumber: string,
    over: Partial<ScoredCandidate> = {},
  ): ScoredCandidate => ({
    candidate: cand(name, { company_number: companyNumber }),
    tier: 'A',
    score: 1,
    ...over,
  });
  const numbers = (candidates: ScoredCandidate[]) =>
    candidates.map((c) => c.candidate.company_number);

  // Made-up names. Both equal the register's once the designation is off: one states its kind, one states none.
  test('a register name ending Ltd is the Limited, not the body registered under the bare name', () => {
    const kept = ofRegisterKind('Smith & Jones Ltd', null, [
      scored('SMITH & JONES', 'CE000001'),
      scored('SMITH & JONES LIMITED', '01111111'),
    ]);
    expect(numbers(kept)).toEqual(['01111111']);
  });

  // Made-up names: an inexact tier does not read the kind, so two kinds can tie there.
  test('candidates of two kinds tied on token similarity narrow to the register’s', () => {
    const kept = ofRegisterKind('Smith & Jones LLP', null, [
      scored('SMITH & JONES LIMITED', '01111111', { tier: 'C' }),
      scored('SMITH AND JONES LLP', 'OC000001', { tier: 'C' }),
    ]);
    expect(numbers(kept)).toEqual(['OC000001']);
  });

  test('a register name that states no kind narrows nothing', () => {
    const both = [
      scored('SPECTRA', 'CE010648'),
      scored('SPECTRA C.I.C.', '07975254'),
    ];
    expect(ofRegisterKind('Spectra', null, both)).toBe(both);
  });

  test('with no candidate of the kind, every candidate stands', () => {
    const companies = [
      scored('SMITH & JONES LIMITED', '01111111', { tier: 'C' }),
      scored('SMITH AND JONES CIC', '02222222', { tier: 'C' }),
    ];
    expect(ofRegisterKind('Smith & Jones LLP', null, companies)).toBe(
      companies,
    );
  });

  test('a weaker candidate of the kind does not displace the best-scored', () => {
    const mixed = [
      scored('SMITH & JONES LIMITED', '01111111', { tier: 'C', score: 1 }),
      scored('SMITH JONES PARTNERS LLP', 'OC000001', { tier: 'C', score: 0.9 }),
    ];
    expect(ofRegisterKind('Smith & Jones LLP', null, mixed)).toBe(mixed);
  });

  // "OTHER PLC" is made up. Both once held the name as a PLC; one re-registered as Limited.
  test('previous-name matches are never narrowed by what the company is called now', () => {
    const both = [
      scored('GALLIFORD TRY LIMITED', '00836539', { tier: 'B', score: 0.95 }),
      scored('OTHER PLC', '09999999', { tier: 'B', score: 0.95 }),
    ];
    expect(ofRegisterKind('Galliford Try Plc', null, both)).toBe(both);
  });

  // Made-up entry: the register names a PLC and gives the number of the Limited; a PLC of the name exists too.
  test('the company whose number the register gives is not passed over for its designation', () => {
    const both = [
      scored('NORTHGATE LIMITED', '00000042'),
      scored('NORTHGATE PLC', '00000099'),
    ];
    expect(numbers(ofRegisterKind('Northgate PLC', '00000042', both))).toEqual([
      '00000042',
      '00000099',
    ]);
  });

  test('a register number that is no candidate’s narrows as the name alone does', () => {
    const both = [
      scored('NORTHGATE LIMITED', '00000042'),
      scored('NORTHGATE PLC', '00000099'),
    ];
    expect(numbers(ofRegisterKind('Northgate PLC', '00000077', both))).toEqual([
      '00000099',
    ]);
    expect(numbers(ofRegisterKind('Northgate PLC', null, both))).toEqual([
      '00000099',
    ]);
  });

  test('the numbered company alone narrows nothing when no candidate is of the kind', () => {
    const companies = [
      scored('NORTHGATE LIMITED', '00000042', { tier: 'C' }),
      scored('NORTHGATE GROUP CIC', '00000099', { tier: 'C' }),
    ];
    expect(ofRegisterKind('Northgate LLP', '00000042', companies)).toBe(
      companies,
    );
  });
});

describe('pickCandidate', () => {
  const placed = (
    name: string,
    companyNumber: string,
    locality: string,
    over: Partial<ScoredCandidate> = {},
  ): ScoredCandidate => ({
    candidate: cand(name, { company_number: companyNumber, locality }),
    tier: 'C',
    score: 1,
    ...over,
  });
  const company = (picked: ScoredCandidate | 'tied') =>
    picked === 'tied' ? 'tied' : picked.candidate.company_number;

  // Made-up names throughout, but for Galliford Try.
  const partnership = (town: string) =>
    placed('SMITH AND JONES LLP', 'OC000001', town);
  const limited = (town: string) =>
    placed('SMITH & JONES LIMITED', '01111111', town);

  test('the kind decides where the place cannot', () => {
    const both = [limited('London'), partnership('London')];
    expect(
      company(pickCandidate('Smith & Jones LLP', null, both, 'London', null)),
    ).toBe('OC000001');
    expect(
      company(pickCandidate('Smith & Jones LLP', null, both, 'Hull', null)),
    ).toBe('OC000001');
    expect(
      company(pickCandidate('Smith & Jones LLP', null, both, null, null)),
    ).toBe('OC000001');
  });

  test('kind and place that agree pick the one candidate', () => {
    const both = [limited('Leeds'), partnership('London')];
    expect(
      company(pickCandidate('Smith & Jones LLP', null, both, 'London', null)),
    ).toBe('OC000001');
  });

  test('the kind never overrules the place: the two disagreeing decide nothing', () => {
    const both = [limited('Leeds'), partnership('London')];
    expect(pickCandidate('Smith & Jones LLP', null, both, 'Leeds', null)).toBe(
      'tied',
    );
  });

  test('a county borne out by the passed-over candidate alone disagrees too', () => {
    const both = [
      placed('SMITH & JONES LIMITED', '01111111', 'Otley', {
        candidate: cand('SMITH & JONES LIMITED', {
          company_number: '01111111',
          locality: 'Otley',
          region: 'West Yorkshire',
        }),
      }),
      partnership('London'),
    ];
    expect(
      pickCandidate('Smith & Jones LLP', null, both, 'Leeds', 'West Yorkshire'),
    ).toBe('tied');
  });

  test('a town among the kept candidates outweighs a county among the passed over', () => {
    const both = [
      placed('SMITH & JONES LIMITED', '01111111', 'Otley', {
        candidate: cand('SMITH & JONES LIMITED', {
          company_number: '01111111',
          locality: 'Otley',
          region: 'West Yorkshire',
        }),
      }),
      partnership('Leeds'),
    ];
    expect(
      company(
        pickCandidate(
          'Smith & Jones LLP',
          null,
          both,
          'Leeds',
          'West Yorkshire',
        ),
      ),
    ).toBe('OC000001');
  });

  test('a register name that states no kind is the locality tiebreak alone', () => {
    const both = [limited('Leeds'), partnership('London')];
    expect(
      company(pickCandidate('Smith & Jones', null, both, 'Leeds', null)),
    ).toBe('01111111');
    expect(pickCandidate('Smith & Jones', null, both, 'Hull', null)).toBe(
      'tied',
    );
  });

  // "OTHER PLC" is made up: before the fix it took the join from the re-registered company in the sponsor's own town.
  test('a previous-name tie goes to the company in the sponsor’s town, whatever each is called now', () => {
    const both = [
      placed('GALLIFORD TRY LIMITED', '00836539', 'Uxbridge', {
        tier: 'B',
        score: 0.95,
      }),
      placed('OTHER PLC', '09999999', 'York', { tier: 'B', score: 0.95 }),
    ];
    expect(
      company(
        pickCandidate('Galliford Try Plc', null, both, 'Uxbridge', 'Middlesex'),
      ),
    ).toBe('00836539');
  });

  test('one candidate is picked whatever it states', () => {
    expect(
      company(
        pickCandidate(
          'Smith & Jones LLP',
          null,
          [limited('Leeds')],
          'Hull',
          null,
        ),
      ),
    ).toBe('01111111');
  });

  // Made-up entry: the number says the Limited, the name says the PLC, and both stand in the sponsor's town.
  test('the register’s own number and its designation disagreeing decide nothing', () => {
    const both = [
      placed('NORTHGATE LIMITED', '00000042', 'Leeds', { tier: 'A' }),
      placed('NORTHGATE PLC', '00000099', 'Leeds', { tier: 'A' }),
    ];
    expect(
      pickCandidate('Northgate PLC', '00000042', both, 'Leeds', null),
    ).toBe('tied');
    expect(pickCandidate('Northgate PLC', '00000042', both, null, null)).toBe(
      'tied',
    );
  });

  test('a register number that is neither candidate’s leaves the kind to decide', () => {
    const both = [
      placed('NORTHGATE LIMITED', '00000042', 'Leeds', { tier: 'A' }),
      placed('NORTHGATE PLC', '00000099', 'Leeds', { tier: 'A' }),
    ];
    expect(
      company(pickCandidate('Northgate PLC', '00000077', both, 'Leeds', null)),
    ).toBe('00000099');
  });

  test('the place decides between the numbered company and the one of the kind', () => {
    const apart = [
      placed('NORTHGATE LIMITED', '00000042', 'Leeds', { tier: 'A' }),
      placed('NORTHGATE PLC', '00000099', 'York', { tier: 'A' }),
    ];
    expect(
      company(pickCandidate('Northgate PLC', '00000042', apart, 'Leeds', null)),
    ).toBe('00000042');
    expect(
      company(pickCandidate('Northgate PLC', '00000042', apart, 'York', null)),
    ).toBe('00000099');
  });
});

describe('registerNameFor', () => {
  const numbered = cand('NORTHGATE LIMITED', { company_number: '00000042' });

  // Made-up entry: the number says which body it is, whatever the name states.
  test('the company the register numbers is compared without the entry’s designation', () => {
    const name = registerNameFor('Northgate LLP', '00000042', '00000042');
    expect(name).toBe('Northgate');
    expect(matchTierA(name, numbered)).not.toBeNull();
  });

  test('any other company is compared with the name as the register writes it', () => {
    expect(registerNameFor('Northgate LLP', '00000042', '00000099')).toBe(
      'Northgate LLP',
    );
    expect(registerNameFor('Northgate LLP', null, '00000042')).toBe(
      'Northgate LLP',
    );
    expect(registerNameFor('Northgate LLP', undefined, '00000042')).toBe(
      'Northgate LLP',
    );
  });

  // The squash key folds full-width letters, so the numbered company must not depend on their width.
  test('a designation in full-width letters comes off as well', () => {
    const name = registerNameFor('NORTHGATE ＬＬＰ', '00000042', '00000042');
    expect(name).toBe('NORTHGATE');
    expect(matchTierA(name, numbered)).not.toBeNull();
  });
});

describe('isInexactOtherKind', () => {
  const match = (
    over: Partial<Parameters<typeof isInexactOtherKind>[0]> = {},
  ) => ({
    matchMethod: 'token_sim',
    legalName: 'Irwin Mitchell LLP',
    companyName: 'IRWIN MITCHELL LIMITED',
    registerNumber: null,
    companyNumber: '06789204',
    ...over,
  });

  // The search does not always return the partnership; the company of the same name is then the only candidate.
  test('token similarity on a company of another kind is a namesake until looked at', () => {
    expect(isInexactOtherKind(match())).toBe(true);
    expect(isInexactOtherKind(match({ matchMethod: 'fuzzy_edit' }))).toBe(true);
  });

  test.each(['exact', 'exact_squash', 'previous_name'])(
    'the %s tier reads the kind for itself',
    (matchMethod) => {
      expect(isInexactOtherKind(match({ matchMethod }))).toBe(false);
    },
  );

  test('a company of the register’s kind, or a register name stating none, is not one', () => {
    expect(
      isInexactOtherKind(match({ companyName: 'IRWIN & MITCHELL LLP' })),
    ).toBe(false);
    expect(isInexactOtherKind(match({ legalName: 'Irwin Mitchell' }))).toBe(
      false,
    );
  });

  test('the company whose number the register gives is never one', () => {
    expect(isInexactOtherKind(match({ registerNumber: '06789204' }))).toBe(
      false,
    );
  });
});
