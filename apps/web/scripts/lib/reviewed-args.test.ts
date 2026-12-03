import { describe, expect, test } from 'bun:test';

import { DEFAULT_DELAY_MS, parseReviewedArgs } from './reviewed-args.ts';

describe('parseReviewedArgs', () => {
  test('a list alone is a dry run', () => {
    expect(parseReviewedArgs(['--list=reviewed.json'])).toEqual({
      list: 'reviewed.json',
      backup: undefined,
      report: undefined,
      apply: false,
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
      delayMs: 1000,
    });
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
    for (const args of [
      ['--list=reviewed.json', '--apply'],
      ['--list=reviewed.json', '--apply', '--backup='],
    ]) {
      expect(() => parseReviewedArgs(args)).toThrow('--apply needs --backup');
    }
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
    for (const args of [[], ['--list='], ['--dry-run']]) {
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
