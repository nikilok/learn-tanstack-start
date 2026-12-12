import { describe, expect, test } from 'bun:test';

import {
  DESIGNATION_END,
  DESIGNATION_END_LOOSE,
  designationKind,
  endsWithDesignation,
  nameSameKind,
} from './designation';

/** Names below are real register and Companies House entries. */

describe('designationKind', () => {
  test.each([
    ['Fortnum & Mason Plc', 'plc'],
    ['FORTNUM & MASON PUBLIC LIMITED COMPANY', 'plc'],
    ['MILLCROFT SERVICES P.L.C.', 'plc'],
    ['Red Loft LLP', 'llp'],
    ['RED LOFT LIMITED LIABILITY PARTNERSHIP', 'llp'],
    ['RED LOFT LIMITED', 'limited'],
    ['Wern Vets Ltd', 'limited'],
    ['WERN VETS CYF', 'limited'],
    ['NANT-Y-FOEL CYFYNGEDIG', 'limited'],
    ['Spectra C.I.C.', 'cic'],
    ['CJB SERVICES COMMUNITY INTEREST COMPANY', 'cic'],
    ['Livewell Southwest (CIC)', 'cic'],
  ] as const)('%s names a %s', (name, kind) => {
    expect(designationKind(name)).toBe(kind);
  });

  test.each(['FW Thorpe', 'Development Bank of Wales', 'The Plc Company'])(
    'a name ending with no designation names no kind: %s',
    (name) => {
      expect(designationKind(name)).toBeNull();
    },
  );

  test.each(['Kent CCC', 'Ideas Unlimited', 'Sound LP'])(
    'a form that is also a word or initials names no kind: %s',
    (name) => {
      expect(designationKind(name)).toBeNull();
    },
  );

  test('letters the comparison folds are read as it reads them', () => {
    expect(designationKind('Red Loft ＬＬＰ')).toBe('llp');
    expect(nameSameKind('Red Loft ＬＬＰ', 'RED LOFT LIMITED')).toBe(false);
  });

  test('the designation that ends the name is the one read', () => {
    expect(designationKind('EMPANDA CARE & SUPPORT LTD CIC')).toBe('cic');
    expect(designationKind('More2Childcare CIC Ltd')).toBe('limited');
  });
});

describe('nameSameKind', () => {
  test.each([
    ['Fortnum & Mason Plc', 'FORTNUM & MASON PUBLIC LIMITED COMPANY'],
    ['Wern Vets Ltd', 'WERN VETS CYF'],
    ['Oxford Downs Cricket Club', 'OXFORD DOWNS CRICKET CLUB CIC'],
    ['RED LOFT LIMITED LIABILITY PARTNERSHIP', 'Red Loft'],
  ])('%s and %s can be one body’s names', (a, b) => {
    expect(nameSameKind(a, b)).toBe(true);
  });

  test.each([
    ['Red Loft LLP', 'RED LOFT LIMITED'],
    ['Prudential PLC', 'PRUDENTIAL LIMITED'],
    ['Interneuron CIC', 'INTERNEURON LIMITED'],
  ])('%s and %s are two bodies’ names', (a, b) => {
    expect(nameSameKind(a, b)).toBe(false);
    expect(nameSameKind(b, a)).toBe(false);
  });
});

describe('DESIGNATION_END', () => {
  test.each([
    ['FORTNUM & MASON PUBLIC LIMITED COMPANY', 'FORTNUM & MASON'],
    ['Fortnum & Mason Plc', 'Fortnum & Mason'],
    ['MILLCROFT SERVICES P.L.C.', 'MILLCROFT SERVICES'],
    ['GARRIGUES UK LIMITED LIABILITY PARTNERSHIP', 'GARRIGUES UK'],
    ['WERN VETS CYF', 'WERN VETS'],
    ['DUMFRIES FREIGHT LTD.', 'DUMFRIES FREIGHT'],
  ])('%s is compared as %s', (name, stem) => {
    expect(name.replace(DESIGNATION_END, '')).toBe(stem);
  });

  test('only the designation that ends the name comes off', () => {
    expect('DNIPRO UK LTD LIMITED'.replace(DESIGNATION_END, '')).toBe(
      'DNIPRO UK LTD',
    );
  });

  test.each(['Kent CCC', 'Ideas Unlimited', 'ABC LIMITED PARTNERSHIP', 'PLC'])(
    'nothing comes off %s',
    (name) => {
      expect(name.replace(DESIGNATION_END, '')).toBe(name);
    },
  );
});

describe('DESIGNATION_END_LOOSE', () => {
  test.each([
    ['Leaf.fm, ltd', 'Leaf.fm'],
    ['CAREL U.K. LTD.', 'CAREL U.K'],
    ['HUDL UK, LIMITED', 'HUDL UK'],
    ['Livewell Southwest (CIC)', 'Livewell Southwest'],
    ['Corilla Plastics (Bridgend Ltd)', 'Corilla Plastics (Bridgend'],
    ['Launch Tech Uk Ltd..', 'Launch Tech Uk'],
    ['Spectra C.I.C.', 'Spectra'],
  ])('%s is compared as %s', (name, stem) => {
    expect(name.replace(DESIGNATION_END_LOOSE, '')).toBe(stem);
  });

  test('initials are never cut out of longer ones', () => {
    const name = 'VINSON & ELKINS R.L.L.P.';
    expect(name.replace(DESIGNATION_END_LOOSE, '')).toBe(name);
  });

  test('a bracket that closes something else is left alone', () => {
    expect('INVACARE (UK) LIMITED'.replace(DESIGNATION_END_LOOSE, '')).toBe(
      'INVACARE (UK)',
    );
  });
});

describe('endsWithDesignation', () => {
  test.each([
    'Northgate Bakery Ltd',
    'Northgate Bakery L.T.D.',
    'Northgate Bakery LLP , ',
    'Northgate Bakery (UK) Limited',
    'Northgate Bakery (Holdings Ltd)',
    'FORTNUM & MASON PUBLIC LIMITED COMPANY',
    'RED LOFT LIMITED LIABILITY PARTNERSHIP',
    'Spectra C.I.C.',
    'WERN VETS CYF',
    'Kent CCC',
    'Ideas Unlimited',
    'ABC LIMITED PARTNERSHIP',
    'Sound LP',
  ])('%s ends with one', (name) => {
    expect(endsWithDesignation(name)).toBe(true);
  });

  test.each(['Northgate Bakery', 'The Plc Company', 'Smith & Co'])(
    '%s ends with none',
    (name) => {
      expect(endsWithDesignation(name)).toBe(false);
    },
  );
});
