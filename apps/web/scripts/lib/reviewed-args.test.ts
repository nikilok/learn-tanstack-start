import { describe, expect, test } from 'bun:test';

import { DEFAULT_DELAY_MS, parseReviewedArgs } from './reviewed-args.ts';

describe('parseReviewedArgs', () => {
  test('a list alone is a dry run', () => {
    expect(parseReviewedArgs(['--list=reviewed.json'])).toEqual({
      list: 'reviewed.json',
      backup: undefined,
      report: undefined,
      apply: false,
      confirm: false,
      delayMs: DEFAULT_DELAY_MS,
    });
  });

  test('--dry-run says the same out loud', () => {
    expect(parseReviewedArgs(['--list=reviewed.json', '--dry-run'])).toEqual(
      parseReviewedArgs(['--list=reviewed.json']),
    );
  });

  test('applying takes the list and a backup file', () => {
    expect(
      parseReviewedArgs([
        '--list=reviewed.json',
        '--backup=out/backup=1.json',
        '--apply',
        '--report=out/report.json',
        '--delay=1000',
      ]),
    ).toEqual({
      list: 'reviewed.json',
      backup: 'out/backup=1.json',
      report: 'out/report.json',
      apply: true,
      confirm: false,
      delayMs: 1000,
    });
  });

  test('--confirm says the list confirms the sites its rows hold, on a plan or an apply', () => {
    expect(parseReviewedArgs(['--list=held.json', '--confirm'])).toMatchObject({
      confirm: true,
      apply: false,
    });
    expect(
      parseReviewedArgs([
        '--confirm',
        '--list=held.json',
        '--backup=backup.json',
        '--apply',
      ]),
    ).toMatchObject({ confirm: true, apply: true, backup: 'backup.json' });
    // Left out, the list is one of sites for rows holding none.
    expect(parseReviewedArgs(['--list=reviewed.json']).confirm).toBe(false);
  });

  test('a mistyped --confirm stops the run: it must not apply the other kind of list', () => {
    for (const flag of ['--confirm=true', '--confirmed', '--confrim']) {
      expect(() => parseReviewedArgs(['--list=held.json', flag])).toThrow(
        'Unknown arguments',
      );
    }
  });

  test('a dry run asked to write stops the run', () => {
    expect(() =>
      parseReviewedArgs([
        '--list=reviewed.json',
        '--backup=backup.json',
        '--apply',
        '--dry-run',
      ]),
    ).toThrow('--dry-run and --apply cannot both be passed');
  });

  test('an apply with nowhere to back up to stops the run', () => {
    expect(() =>
      parseReviewedArgs(['--list=reviewed.json', '--apply']),
    ).toThrow('--apply needs --backup');
  });

  test('a flag given with no value stops the run: it is not read as left out', () => {
    // Left out, `--report` writes no report and `--delay` takes the default;
    // given empty, either would run as something other than what was asked.
    for (const [args, flag] of [
      [['--list=reviewed.json', '--report='], 'report'],
      [['--list=reviewed.json', '--delay='], 'delay'],
      [['--list=reviewed.json', '--backup='], 'backup'],
      [['--list=reviewed.json', '--apply', '--backup='], 'backup'],
      [['--list='], 'list'],
      [['--list=', '--report=out.json'], 'list'],
      [['--list=reviewed.json', '--dry-run', '--report='], 'report'],
    ] as const) {
      expect(() => parseReviewedArgs([...args])).toThrow(
        `--${flag} needs a value`,
      );
    }
  });

  test('a valued flag given twice stops the run: neither value is chosen for it', () => {
    for (const [args, flag] of [
      [
        ['--list=reviewed.json', '--report=a.json', '--report=b.json'],
        'report',
      ],
      // The second one empty: not read as the first alone.
      [['--list=reviewed.json', '--report=a.json', '--report='], 'report'],
      [['--list=reviewed.json', '--delay=0', '--delay=400'], 'delay'],
      [['--list=a.json', '--list=b.json'], 'list'],
      [['--list=a.json', '--list=a.json'], 'list'],
      [
        ['--list=a.json', '--apply', '--backup=a.json', '--backup=b.json'],
        'backup',
      ],
    ] as const) {
      expect(() => parseReviewedArgs([...args])).toThrow(
        `--${flag} is given twice`,
      );
    }
  });

  test('a flag left out stays valid, each with its default', () => {
    expect(parseReviewedArgs(['--list=reviewed.json'])).toMatchObject({
      report: undefined,
      backup: undefined,
      delayMs: DEFAULT_DELAY_MS,
    });
    expect(
      parseReviewedArgs(['--list=reviewed.json', '--report=out.json']),
    ).toMatchObject({ report: 'out.json', delayMs: DEFAULT_DELAY_MS });
    expect(
      parseReviewedArgs(['--list=reviewed.json', '--delay=250']),
    ).toMatchObject({ report: undefined, delayMs: 250 });
  });

  test('a backup path on a run that writes no backup stops the run', () => {
    for (const args of [
      ['--list=reviewed.json', '--backup=backup.json'],
      ['--list=reviewed.json', '--backup=backup.json', '--dry-run'],
    ]) {
      expect(() => parseReviewedArgs(args)).toThrow(
        '--backup is only read with --apply',
      );
    }
  });

  test('no list stops the run', () => {
    for (const args of [[], ['--dry-run'], ['--report=out.json']]) {
      expect(() => parseReviewedArgs(args)).toThrow('--list needs a file');
    }
  });

  test('an argument it does not know stops the run: a mistyped flag must not turn an apply into a dry run, or the reverse', () => {
    for (const args of [
      ['--list=reviewed.json', '--aply'],
      ['--list=reviewed.json', '--dryrun'],
      // As a shell passes `--list reviewed.json`: two arguments, neither one read.
      ['--list', 'reviewed.json'],
      ['--list=reviewed.json', '--apply=true'],
      ['--list=reviewed.json', '--dry-run=false'],
      ['--list=reviewed.json', 'extra.json'],
    ]) {
      expect(() => parseReviewedArgs(args)).toThrow('Unknown arguments');
    }
  });

  test('a delay that is not a whole number stops the run', () => {
    for (const delay of ['fast', '1.5', '-1', '1e3']) {
      expect(() =>
        parseReviewedArgs(['--list=reviewed.json', `--delay=${delay}`]),
      ).toThrow('Invalid delay');
    }
    expect(
      parseReviewedArgs(['--list=reviewed.json', '--delay=0']).delayMs,
    ).toBe(0);
  });
});
