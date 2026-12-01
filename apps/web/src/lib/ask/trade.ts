// The registered trade a question named, as a listing its answer can link
// to: every sponsor the register places there, read or not.

import {
  canonicalSearchParams,
  type SearchUrlParams,
} from '@ss/search-filters';

import { applyOverlay } from './overlay';

/** The most sponsors a trade may list for an answer to link to it: one judged slice's worth, so a class too broad to read through is never offered. */
export const TRADE_LISTING_MAX = 400;

/** The most classes a trade spans beside its first: the engine names three at most. */
const MORE_MAX = 2;

/** The longest class label kept; the register's own descriptions are shorter. */
const LABEL_MAX = 200;

/** A question's registered trade as its listing: the surest class's register description, how many further classes the trade spans, how many sponsors the register lists there under the question's filters, and the filter set that lists them. */
export type AskTrade = {
  label: string;
  more: number;
  count: number;
  params: SearchUrlParams;
};

/** The filter set listing a trade's sponsors: the question's filters over the base, as its answer applies them, with the trade's codes in place of any sector, industry or codes they held. */
export function tradeListingParams(
  base: SearchUrlParams,
  filters: SearchUrlParams,
  codes: readonly string[],
): SearchUrlParams {
  const merged = applyOverlay(base, filters);
  delete merged.sicSection;
  delete merged.industry;
  return canonicalSearchParams({ ...merged, sic: codes.join(',') });
}

/** The trade as an answer links to it; null when there is nothing to link: no class named, nobody listed, or more listed than TRADE_LISTING_MAX. `labels` are the classes' register descriptions, surest first. */
export function askTrade(
  labels: readonly string[],
  count: number,
  params: SearchUrlParams,
): AskTrade | null {
  const label = labels[0];
  if (label === undefined || count < 1 || count > TRADE_LISTING_MAX)
    return null;
  return {
    label,
    more: Math.min(labels.length - 1, MORE_MAX),
    count,
    params,
  };
}

/** A value as a trade, its filter set re-validated through the registry: null when it is not one of ours. */
export function parseTrade(value: unknown): AskTrade | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Partial<AskTrade>;
  if (
    typeof v.label !== 'string' ||
    !v.label.trim() ||
    v.label.length > LABEL_MAX ||
    typeof v.count !== 'number' ||
    !Number.isInteger(v.count) ||
    v.count < 1 ||
    v.count > TRADE_LISTING_MAX ||
    typeof v.more !== 'number' ||
    !Number.isInteger(v.more) ||
    v.more < 0 ||
    v.more > MORE_MAX ||
    v.params === null ||
    typeof v.params !== 'object' ||
    Array.isArray(v.params)
  )
    return null;
  const params = canonicalSearchParams(v.params);
  // A trade's listing is its codes: a set without them lists something else.
  if (!params.sic) return null;
  return { label: v.label, more: v.more, count: v.count, params };
}

/** What an answer says of its trade and what the link reads: the register's claim alone, as nothing was read of these sponsors. */
export function tradeCopy(trade: AskTrade): { text: string; action: string } {
  const one = trade.count === 1;
  // An order lists the same sponsors: only what narrows them is a filter.
  const filtered = Object.keys(trade.params).some(
    (key) => key !== 'sic' && key !== 'sort' && key !== 'order',
  );
  const classes =
    trade.more === 0
      ? ''
      : trade.more === 1
        ? ' and 1 related class'
        : ` and ${trade.more} related classes`;
  return {
    text: `${one ? '1 sponsor' : `${trade.count} sponsors`}${filtered ? ' within your filters' : ''} ${one ? 'is' : 'are'} registered at Companies House under “${trade.label}”${classes}.`,
    action: one ? 'See it' : `See all ${trade.count}`,
  };
}
