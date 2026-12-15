/**
 * The second search's command line, read strictly: an argument it does not
 * know, a flag given no value, or one that belongs to the other kind of run
 * stops the run before anything is spent.
 */

import { DISCLOSURE_PATHS } from '../../src/lib/websites/fetch-policy.ts';
import {
  parseShard,
  type Shard,
  workerSearchCeiling,
} from '../../src/lib/websites/shard.ts';
import { ADDRESS_GAP_MS } from './address-gate.ts';
import { parseStrictInt } from './script-utils.ts';

/** The flags that take a value. */
const VALUED = [
  'shard',
  'max-rows',
  'max-searches',
  'delay',
  'address-delay',
  'max-disclosure',
  'sample',
  'seed',
  'report',
] as const;

/** Every argument the script reads. */
const KNOWN_ARG = new RegExp(`^--(?:no-render|(?:${VALUED.join('|')})=.*)$`);

/** Flags that only a sample reads. */
const SAMPLE_ONLY = ['seed', 'report', 'address-delay', 'max-disclosure'];

/** Flags a sample has no use for: it draws its own number of rows, from every worker's. */
const NOT_FOR_SAMPLE = ['shard', 'max-rows'];

/** What a seeded sample was asked for. */
export type SampleArgs = {
  seed: string;
  /** Where each sampled row's detail goes; absent, only counts are kept. */
  reportFile?: string;
  /** Whether silent candidates are read again in a browser. */
  render: boolean;
  /** Least time between two requests to one hosting address. */
  addressDelayMs: number;
  /** Fixed disclosure paths the walk reads. */
  maxPaths: number;
};

/** What a run of the script was asked for. */
export type SecondSearchArgs = {
  shard: Shard;
  /** Companies the run takes: a sample's size, when it is one. */
  maxRows: number;
  /** Searches the run may spend, already clamped to the worker's share of the run ceiling. */
  maxSearches: number;
  delayMs: number;
  /** The seeded sample asked for; null for a run that stores. */
  sample: SampleArgs | null;
};

/** The value of a `--name=value` argument, or undefined when it was not passed. */
function valueOf(args: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

/**
 * Read the script's arguments; throws on one it does not know, a flag with no
 * value, a sample without a seed, or a flag given to the kind of run that
 * does not read it.
 */
export function parseSecondSearchArgs(
  args: readonly string[],
): SecondSearchArgs {
  const unknown = args.filter((arg) => !KNOWN_ARG.test(arg));
  if (unknown.length > 0) {
    throw new Error(`Unknown arguments: ${unknown.join(' ')}`);
  }
  // A flag with no value is not one left out: `--report=` would run a sample and keep no report.
  for (const name of VALUED) {
    if (valueOf(args, name) === '') throw new Error(`--${name} needs a value`);
  }
  const size = valueOf(args, 'sample');
  const noRender = args.includes('--no-render');
  if (size === undefined) {
    for (const name of SAMPLE_ONLY) {
      if (valueOf(args, name) !== undefined) {
        throw new Error(`--${name} applies to a --sample`);
      }
    }
    if (noRender) throw new Error('--no-render applies to a --sample');
  } else {
    if (valueOf(args, 'seed') === undefined) {
      throw new Error('--sample needs --seed');
    }
    for (const name of NOT_FOR_SAMPLE) {
      if (valueOf(args, name) !== undefined) {
        throw new Error(`--${name} does not apply to a --sample`);
      }
    }
  }

  const shard = parseShard(valueOf(args, 'shard'));
  const maxRows =
    size === undefined
      ? parseStrictInt(valueOf(args, 'max-rows') ?? '500', 'max-rows')
      : parseStrictInt(size, 'sample');
  // Two searches a company by default, the most one can take; the ceiling is the one figure an input cannot raise.
  const maxSearches = Math.min(
    parseStrictInt(
      valueOf(args, 'max-searches') ?? String(maxRows * 2),
      'max-searches',
    ),
    workerSearchCeiling(shard),
  );
  const delayMs = parseStrictInt(valueOf(args, 'delay') ?? '400', 'delay');
  if (size === undefined) {
    return { shard, maxRows, maxSearches, delayMs, sample: null };
  }
  return {
    shard,
    maxRows,
    maxSearches,
    delayMs,
    sample: {
      seed: valueOf(args, 'seed') as string,
      reportFile: valueOf(args, 'report'),
      render: !noRender,
      addressDelayMs: parseStrictInt(
        valueOf(args, 'address-delay') ?? String(ADDRESS_GAP_MS),
        'address-delay',
      ),
      maxPaths: parseStrictInt(
        valueOf(args, 'max-disclosure') ?? String(DISCLOSURE_PATHS.length),
        'max-disclosure',
      ),
    },
  };
}
