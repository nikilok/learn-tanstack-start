/**
 * The reviewed-sites script's command line, read strictly: an argument it
 * does not know, or a flag missing its value, stops the run rather than
 * starting a different one from the one asked for.
 */

import { parseStrictInt } from './script-utils.ts';

/** Every argument the script reads. */
const KNOWN_ARG =
  /^--(?:apply|confirm|dry-run|(?:list|backup|report|delay)=.*)$/;

/** Pause before each fetch when none is given, in milliseconds. */
export const DEFAULT_DELAY_MS = 400;

/** What a run of the reviewed-sites script was asked for. */
export type ReviewedArgs = {
  /** The JSON list of reviewed sites. */
  list: string;
  /** Where the rows are backed up before any write; needed to apply. */
  backup?: string;
  /** Where each listed site's outcome is written, for the run's own records. */
  report?: string;
  /** Write; without it the run only plans. */
  apply: boolean;
  /** The list confirms the sites its rows hold, where it otherwise gives sites to rows holding none. */
  confirm: boolean;
  /** Pause before each fetch, in milliseconds. */
  delayMs: number;
};

/** The value of a `--name=value` argument, or undefined when it was not passed; one passed twice, or with no value, stops the run. */
function valueOf(args: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  const given = args.filter((arg) => arg.startsWith(prefix));
  if (given.length > 1) throw new Error(`--${name} is given twice`);
  const value = given[0]?.slice(prefix.length);
  if (value === '') throw new Error(`--${name} needs a value`);
  return value;
}

/** Read the script's arguments; throws on one it does not know, a flag given twice or with no value, no list, an apply with nowhere to back up to, or a dry run asked to write. */
export function parseReviewedArgs(args: readonly string[]): ReviewedArgs {
  const unknown = args.filter((arg) => !KNOWN_ARG.test(arg));
  if (unknown.length > 0) {
    throw new Error(`Unknown arguments: ${unknown.join(' ')}`);
  }
  const list = valueOf(args, 'list');
  if (list === undefined) throw new Error('--list needs a file');
  const backup = valueOf(args, 'backup');
  const apply = args.includes('--apply');
  if (apply && args.includes('--dry-run')) {
    throw new Error('--dry-run and --apply cannot both be passed');
  }
  if (apply && backup === undefined) {
    throw new Error('--apply needs --backup, a file that does not exist yet');
  }
  // A plan writes no backup: a path given to one would read as a backup taken.
  if (!apply && backup !== undefined) {
    throw new Error('--backup is only read with --apply');
  }
  const delay = valueOf(args, 'delay');
  return {
    list,
    backup,
    report: valueOf(args, 'report'),
    apply,
    confirm: args.includes('--confirm'),
    delayMs:
      delay === undefined ? DEFAULT_DELAY_MS : parseStrictInt(delay, 'delay'),
  };
}
