// The sector a question named, carried between the plan and each further
// slice of its walk: a `sicSection` value the registry accepts.

import { canonicalSearchParams } from '@ss/search-filters';

/** Whether `value` is a sector as the URL carries one: section letters the registry accepts, in its canonical form, so a record or a request can be trusted with it. */
export function isSector(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    canonicalSearchParams({ sicSection: value }).sicSection === value
  );
}

/** How many companies a first slice had to rank: its shortlist's, and the companies registered in the trade asked for that were judged beside it. No ranking had none. */
export function companiesToRank(
  ranking: {
    shortlist: readonly unknown[];
    registered: readonly unknown[];
  } | null,
): number {
  return ranking ? ranking.shortlist.length + ranking.registered.length : 0;
}

/** Where the sector a question named ends up once its first slice was judged: carried by the ranking as a preference while something was there to rank (companiesToRank), else the filter it was, which a failed rerank still lists under (nothing to rank answers unmatched instead, lib/ask/outcome). No sector places nothing. */
export function placeSector(
  sector: string | null,
  toRank: number,
): { preference: string | null; filter: string | null } {
  if (sector === null) return { preference: null, filter: null };
  return toRank > 0
    ? { preference: sector, filter: null }
    : { preference: null, filter: sector };
}
