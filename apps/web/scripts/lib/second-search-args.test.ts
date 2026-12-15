import { describe, expect, test } from 'bun:test';

import { DISCLOSURE_PATHS } from '../../src/lib/websites/fetch-policy.ts';
import {
  MAX_SEARCHES_PER_RUN,
  MAX_SEARCHES_PER_WORKER,
} from '../../src/lib/websites/shard.ts';
import { ADDRESS_GAP_MS } from './address-gate.ts';
import { parseSecondSearchArgs } from './second-search-args.ts';

const SAMPLE = ['--sample=300', '--seed=s1'];

describe('parseSecondSearchArgs', () => {
  test('a run that stores takes 500 companies and two searches each, as one worker', () => {
    expect(parseSecondSearchArgs([])).toEqual({
      shard: { index: 0, count: 1 },
      maxRows: 500,
      maxSearches: 1000,
      delayMs: 400,
      sample: null,
    });
  });

  test("reads a worker's slice, its rows and its pause", () => {
    expect(
      parseSecondSearchArgs([
        '--shard=3/8',
        '--max-rows=120',
        '--max-searches=200',
        '--delay=0',
      ]),
    ).toEqual({
      shard: { index: 3, count: 8 },
      maxRows: 120,
      maxSearches: 200,
      delayMs: 0,
      sample: null,
    });
  });

  test("no input raises the spend past the worker's share of the run ceiling", () => {
    expect(
      parseSecondSearchArgs(['--max-rows=9000', '--max-searches=99999'])
        .maxSearches,
    ).toBe(MAX_SEARCHES_PER_WORKER);
    expect(
      parseSecondSearchArgs(['--shard=0/16', '--max-rows=9000']).maxSearches,
    ).toBe(Math.floor(MAX_SEARCHES_PER_RUN / 16));
  });

  test('a sample takes its size as its rows, reads as the re-walk does, and keeps no report unless asked', () => {
    expect(parseSecondSearchArgs(SAMPLE)).toEqual({
      shard: { index: 0, count: 1 },
      maxRows: 300,
      maxSearches: 600,
      delayMs: 400,
      sample: {
        seed: 's1',
        reportFile: undefined,
        render: true,
        addressDelayMs: ADDRESS_GAP_MS,
        maxPaths: DISCLOSURE_PATHS.length,
      },
    });
  });

  test("reads a sample's report, its ceiling and how it reads sites", () => {
    const args = parseSecondSearchArgs([
      ...SAMPLE,
      '--report=/tmp/a=b/report.json',
      '--max-searches=350',
      '--no-render',
      '--address-delay=0',
      '--max-disclosure=4',
    ]);
    expect(args.maxSearches).toBe(350);
    expect(args.sample).toEqual({
      seed: 's1',
      // A path may hold an equals sign of its own.
      reportFile: '/tmp/a=b/report.json',
      render: false,
      addressDelayMs: 0,
      maxPaths: 4,
    });
  });

  test('an argument it does not know stops the run', () => {
    // `--shards=3/8` or `--shard 3/8` would search every worker's companies.
    for (const args of [['--shards=3/8'], ['--shard', '3/8'], ['--dry-run']]) {
      expect(() => parseSecondSearchArgs(args)).toThrow('Unknown arguments');
    }
  });

  test('a flag given no value stops the run, a report most of all', () => {
    // `--report=` read as no report: the sample ran, was paid for, and kept none.
    expect(() => parseSecondSearchArgs([...SAMPLE, '--report='])).toThrow(
      '--report needs a value',
    );
    expect(() => parseSecondSearchArgs(['--sample=300', '--seed='])).toThrow(
      '--seed needs a value',
    );
    for (const name of [
      'shard',
      'max-rows',
      'max-searches',
      'delay',
      'sample',
    ]) {
      expect(() => parseSecondSearchArgs([`--${name}=`])).toThrow(
        `--${name} needs a value`,
      );
    }
    for (const name of ['address-delay', 'max-disclosure']) {
      expect(() => parseSecondSearchArgs([...SAMPLE, `--${name}=`])).toThrow(
        `--${name} needs a value`,
      );
    }
  });

  test('a sample needs a seed, and takes no slice or row count of its own', () => {
    expect(() => parseSecondSearchArgs(['--sample=300'])).toThrow(
      '--sample needs --seed',
    );
    expect(() => parseSecondSearchArgs([...SAMPLE, '--shard=0/2'])).toThrow(
      '--shard does not apply to a --sample',
    );
    expect(() => parseSecondSearchArgs([...SAMPLE, '--max-rows=9'])).toThrow(
      '--max-rows does not apply to a --sample',
    );
  });

  test("a sample's flags are refused on a run that stores", () => {
    for (const arg of [
      '--seed=s1',
      '--report=r.json',
      '--address-delay=0',
      '--max-disclosure=4',
    ]) {
      expect(() => parseSecondSearchArgs([arg])).toThrow(
        'applies to a --sample',
      );
    }
    expect(() => parseSecondSearchArgs(['--no-render'])).toThrow(
      '--no-render applies to a --sample',
    );
  });

  test('a number that is not one, or a slice past its split, stops the run', () => {
    expect(() => parseSecondSearchArgs(['--max-rows=ten'])).toThrow(
      'Invalid max-rows',
    );
    expect(() => parseSecondSearchArgs(['--sample=3.5', '--seed=s'])).toThrow(
      'Invalid sample',
    );
    expect(() => parseSecondSearchArgs(['--max-searches=-1'])).toThrow(
      'Invalid max-searches',
    );
    expect(() => parseSecondSearchArgs(['--shard=9/4'])).toThrow(
      'Invalid shard',
    );
  });
});
