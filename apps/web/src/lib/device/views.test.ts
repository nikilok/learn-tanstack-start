import { describe, expect, test } from 'bun:test';

import { createViewNoter } from './views';

/** A noter that records each view it notes. */
function noter() {
  const noted: number[] = [];
  const note = createViewNoter(() => noted.push(noted.length + 1));
  return { note, noted };
}

describe('createViewNoter', () => {
  test('a company shown is one view', () => {
    const { note, noted } = noter();
    note('acme-ltd');
    expect(noted).toHaveLength(1);
  });

  test('the same company noted again, as a double-invoked effect does, is the same view', () => {
    const { note, noted } = noter();
    note('acme-ltd');
    note('acme-ltd');
    note('acme-ltd');
    expect(noted).toHaveLength(1);
  });

  test('each company navigated to is a view of its own', () => {
    const { note, noted } = noter();
    note('acme-ltd');
    note('beta-ltd');
    note('gamma-ltd');
    expect(noted).toHaveLength(3);
  });

  test('a company come back to is a new view', () => {
    const { note, noted } = noter();
    note('acme-ltd');
    note('beta-ltd');
    note('acme-ltd');
    expect(noted).toHaveLength(3);
  });

  test('each mounted page has a noter of its own', () => {
    const first = noter();
    const second = noter();
    first.note('acme-ltd');
    second.note('acme-ltd');
    expect(first.noted).toHaveLength(1);
    expect(second.noted).toHaveLength(1);
  });
});
