// The question that produced the listing, kept for this tab so that coming
// back from a company page restores it: the text in the box, the chips, and
// the hand-set filters that clearing it brings back. The filters themselves
// live in the URL and the durable store like any applied set.

import {
  canonicalSearchParams,
  type SearchUrlParams,
} from '@ss/search-filters';

import type { AskRanking } from './ask-loader';
import { rankedIds } from './ranked-ids';
import { isSector } from './sector';
import { type AskTrade, parseTrade } from './trade';
import { isTrancheOffset, TRANCHES_MAX } from './tranches';

const STORAGE_KEY = 'ss-ask';

/** A plan as it applied: the question, the filters set by hand before it, the merged set's key, its chips, pathway B's ranking when the question said what the organisations do, and the registered trade it named when that has a listing to link to. */
export type AppliedAsk = {
  text: string;
  base: SearchUrlParams;
  mergedKey: string;
  chips: string[];
  ranking: AskRanking | null;
  trade?: AskTrade;
};

/** A value as a ranking: a span, its judged slices as company ids in rank order, each as the listing accepts them, the sector it named or null (a record from before the sector named none), and the walk's next offset or null (lib/ask/tranches); null when it is not one. */
function parseRanking(value: unknown): AskRanking | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Partial<AskRanking>;
  if (
    typeof v.span !== 'string' ||
    !Array.isArray(v.tranches) ||
    !v.tranches.length ||
    v.tranches.length > TRANCHES_MAX
  )
    return null;
  const tranches: string[][] = [];
  for (const tranche of v.tranches) {
    const ids = rankedIds(tranche);
    if (!ids) return null;
    tranches.push(ids);
  }
  const next = v.next ?? null;
  if (next !== null && !isTrancheOffset(next)) return null;
  const sector = v.sector ?? null;
  if (sector !== null && !isSector(sector)) return null;
  return { span: v.span, sector, tranches, next };
}

/** A value as a plan, the base a set of its own re-validated through the registry: null when it is not one of ours. */
export function parseApplied(value: unknown): AppliedAsk | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Partial<AppliedAsk>;
  if (
    typeof v.text !== 'string' ||
    typeof v.mergedKey !== 'string' ||
    v.base === null ||
    typeof v.base !== 'object' ||
    Array.isArray(v.base) ||
    !Array.isArray(v.chips) ||
    !v.chips.every((chip) => typeof chip === 'string')
  )
    return null;
  // A ranking that is not one is a corrupt record, not a plan without one.
  const ranking = v.ranking == null ? null : parseRanking(v.ranking);
  if (v.ranking != null && ranking === null) return null;
  // A trade that is not one costs the plan its link, nothing else.
  const trade = parseTrade(v.trade);
  return {
    text: v.text,
    base: canonicalSearchParams(v.base),
    mergedKey: v.mergedKey,
    chips: v.chips,
    ranking,
    ...(trade ? { trade } : {}),
  };
}

/** The stored record, re-validated: null when absent, corrupt, or not ours. */
export function loadApplied(): AppliedAsk | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? parseApplied(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Keeps a plan for this tab; storage that is unavailable or full keeps nothing, and the listing still works from the URL. */
export function saveApplied(applied: AppliedAsk): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(applied));
  } catch {
    // The question is simply not restored on return, and no record this one
    // would have replaced comes back in its place.
    clearApplied();
  }
}

/** Forgets the plan: the question was cleared, edited, or its filters left the URL. */
export function clearApplied(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nothing kept, nothing to forget */
  }
}
