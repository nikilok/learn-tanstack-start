import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/** A file beside this test, or one in the web app, as text. */
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8');

// One drawing on two surfaces: a tweak to either copy alone fails here.
test('the desktop Santa hat is the web drawing, byte for byte', () => {
  expect(read('./SantaHat.tsx')).toBe(
    read('../../../../web/src/components/SantaHat.tsx'),
  );
});
