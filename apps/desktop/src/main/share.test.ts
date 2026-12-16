import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { copyThenConfirm } from './share.ts';

const quiet = () => spyOn(console, 'error').mockImplementation(() => {});

afterEach(() => {
  (console.error as unknown as { mockRestore?: () => void }).mockRestore?.();
});

describe('copyThenConfirm', () => {
  // Electron 44 made clipboard.writeText async; the old handler said "Copied" before the write landed.
  test('says Copied only once the clipboard write has landed', async () => {
    let land!: () => void;
    const written = new Promise<void>((resolve) => {
      land = resolve;
    });
    const confirmed: string[] = [];
    const done = copyThenConfirm(
      () => written,
      'https://sponsorsearch.co.uk/company/acme',
      () => confirmed.push('copied'),
    );
    await Promise.resolve();
    expect(confirmed).toEqual([]);
    land();
    await done;
    expect(confirmed).toEqual(['copied']);
  });

  test('writes the text it was given', async () => {
    const seen: string[] = [];
    await copyThenConfirm(
      async (text) => {
        seen.push(text);
      },
      'https://sponsorsearch.co.uk/',
      () => {},
    );
    expect(seen).toEqual(['https://sponsorsearch.co.uk/']);
  });

  test('a failed write is logged, never confirmed and never thrown', async () => {
    const log = quiet();
    let confirmed = false;
    await copyThenConfirm(
      () => Promise.reject(new Error('clipboard busy')),
      'x',
      () => {
        confirmed = true;
      },
    );
    expect(confirmed).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });

  test('a write that throws outright is handled the same way', async () => {
    const log = quiet();
    let confirmed = false;
    await copyThenConfirm(
      () => {
        throw new Error('bad argument');
      },
      'x',
      () => {
        confirmed = true;
      },
    );
    expect(confirmed).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });

  test('a confirm into a window that has closed is logged, not thrown', async () => {
    const log = quiet();
    await expect(
      copyThenConfirm(
        async () => {},
        'x',
        () => {
          throw new Error('Object has been destroyed');
        },
      ),
    ).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
  });
});
