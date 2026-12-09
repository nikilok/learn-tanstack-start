// The ask's per-document state as pure decisions: the access a document
// starts with, what a URL arriving somewhere means for a plan, what the box
// offers, and the prefix the offer stands on. The route only wires these to
// React, so the rules are tested rather than read.

import {
  canonicalSearchParams,
  type SearchUrlParams,
} from '@ss/search-filters';

import type { Readiness } from '../device/readiness';
import { type AppliedAsk, parseApplied } from './applied-store';
import type { AskRanking } from './ask-loader';
import type { EmptyReason } from './ask-loader';
import { arrowOffered, askEligible } from './eligibility';
import { describeFilters, paramsKey } from './overlay';
import type { AskTrade } from './trade';

/** Whether this document may ask: known at mount, from the build while asking is public (lib/ask/public), else from the owner hint the server sets (lib/ask/access-hint). */
export type AskAccess = 'open' | 'off';

/** How the ask is going, as the box and the no-results message show it; an empty answer carries why, and `cooldown` is an ask not made because the device is waiting one out. */
export type AskProgress =
  | { status: 'idle' }
  | { status: 'pending' }
  | { status: 'unavailable' }
  | { status: 'cooldown' }
  | { status: 'empty'; reason: EmptyReason; trade?: AskTrade };

/** What the listing says about asking the text as a question: the offer, the wait, why nothing came, or when a device waiting out a cooldown may ask again (lib/ask/cooldown). `keyboard` says the offer can name Enter; a touch device taps the arrow. */
export type AskHint =
  | { status: 'eligible' | 'pending' | 'unavailable'; keyboard: boolean }
  | {
      status: 'empty';
      reason: EmptyReason;
      keyboard: boolean;
      trade?: AskTrade;
    }
  | { status: 'cooldown'; until: number; keyboard: boolean };

/** What the box shows of the ask: a running question, an applied plan, or nothing. */
export type AskBoxMode = 'off' | 'pending' | 'on';

// The plan rides on the router's own history state, as its docs have it, so
// the entry the ask produced restores it by itself: on Forward, on Back onto
// it, on a reload. router-core already declares its internals there, so an
// undeclared field would share nothing with the type and be refused.
declare module '@tanstack/react-router' {
  interface HistoryState {
    /** The plan an entry the ask produced carries (lib/ask/session). */
    ask?: AppliedAsk;
  }
}

/** The history state a plan's own entry carries: the plan itself. */
export function askEntryState(plan: AppliedAsk): { ask: AppliedAsk } {
  return { ask: plan };
}

/** The plan an entry's history state carries, when the ask produced the entry; null for any other entry. */
export function askEntry(state: unknown): AppliedAsk | null {
  return parseApplied((state as { ask?: unknown } | null | undefined)?.ask);
}

/** The same question: the text and the filters it applied, whatever its ranking became. */
const samePlan = (a: AppliedAsk, b: AppliedAsk): boolean =>
  a.text === b.text && a.mergedKey === b.mergedKey;

/**
 * The ranking the listing is restricted to: the applied plan's while the URL
 * holds its filters and no other question's entry has arrived (the next
 * reconcile ends the plan for it, and its rows must not show meanwhile), else
 * the one this entry carries, while a plan is being restored onto it or the
 * live one is ended for it, so the unrestricted listing never runs under a
 * question's own URL. Nothing before hydration: the server never had the
 * entry, and the first client render must match its HTML.
 */
export function listedRanking({
  applied,
  entry,
  urlKey,
  hydrated,
}: {
  applied: AppliedAsk | null;
  entry: AppliedAsk | null;
  urlKey: string;
  hydrated: boolean;
}): AskRanking | null {
  if (!hydrated) return null;
  if (
    applied &&
    (entry === null || samePlan(entry, applied)) &&
    applied.mergedKey === urlKey
  )
    return applied.ranking;
  return entry && entry.mergedKey === urlKey ? entry.ranking : null;
}

/**
 * What the URL arriving somewhere means for the plan. A live plan is its own
 * entry's: `keep` it while this entry carries it (its landing, the entry its
 * about chip rewrote), `end` it on any other entry, whatever the URL's key:
 * another filter set, which the store follows, Back to the typed text, the
 * header logo, a Reset, or another question's own entry (which the next
 * reconcile restores). `restore` the plan an entry the ask produced carries,
 * once the URL holds its filters (none, for a question that only ranked):
 * Forward or Back onto it, a reload of it, or the stored set or the tab's
 * record re-applied after a company page (the rehydrate carries the record
 * as the entry's state). `discard` the tab's record on any other filter URL:
 * a plan superseded while this page was away (a set applied from /filters)
 * must not come back under a hand-set set that happens to equal it. A bare
 * URL leaves the record alone: the rehydrate re-applies the record of a
 * question listed on it, or else the store, next.
 */
export type ReconcileAction = 'keep' | 'end' | 'restore' | 'discard';

/** Decides the action for the URL the page is now on; see ReconcileAction. */
export function reconcileApplied({
  applied,
  hasFilters,
  urlKey,
  entry,
  record,
}: {
  applied: AppliedAsk | null;
  hasFilters: boolean;
  urlKey: string;
  /** The plan this history entry carries, when the ask produced it. */
  entry: AppliedAsk | null;
  /** The tab's record, when there is one. */
  record: AppliedAsk | null;
}): ReconcileAction {
  if (applied) return entry && samePlan(entry, applied) ? 'keep' : 'end';
  if (entry) return entry.mergedKey === urlKey ? 'restore' : 'keep';
  return hasFilters && record ? 'discard' : 'keep';
}

/** What the box may offer for its text (lib/ask/eligibility): `couldPress` for the arrow, on the text as the box holds it (`typed`); `couldAsk` for Enter, on the committed `search` and its name search's verdict, which a text only adding to an empty one holds (`holding`). Neither before the document has mounted, with access closed, or on a device that will never have its key. */
export function askOffers({
  typed,
  search,
  confirmedEmpty,
  holding,
  mounted,
  access,
  device,
  preview,
}: {
  typed: string;
  search: string;
  confirmedEmpty: boolean;
  holding: boolean;
  mounted: boolean;
  access: AskAccess;
  device: Readiness['status'];
  preview: boolean;
}): { couldAsk: boolean; couldPress: boolean } {
  const ready = mounted && access === 'open' && device !== 'off';
  return {
    couldAsk: askEligible({
      confirmedEmpty: confirmedEmpty || holding,
      text: search,
      ready,
      preview,
    }),
    couldPress: arrowOffered({ text: typed.trim(), ready, preview }),
  };
}

/**
 * Whether Enter asks (`eligible`, by `couldAsk`), whether the box shows its
 * arrow (`arrow`, by `couldPress`: `askOffers`), and what the
 * no-results message says.
 * An applied plan or closed access say nothing. A running ask outranks the
 * offer, and the ask's own empty or failed answer outranks it too, so the
 * message explains the answer before the box offers the text again. A
 * device waiting out a cooldown (`cooldown`, the time it ends) is offered
 * nothing, and told when it may ask again wherever Enter's offer would have
 * stood or an ask was just tried.
 */
export function deriveAskHint({
  applied,
  access,
  progress,
  couldAsk,
  couldPress,
  keyboard,
  cooldown = null,
}: {
  applied: boolean;
  access: AskAccess;
  progress: AskProgress;
  couldAsk: boolean;
  couldPress: boolean;
  keyboard: boolean;
  cooldown?: number | null;
}): { eligible: boolean; arrow: boolean; hint: AskHint | null } {
  if (applied || access !== 'open')
    return { eligible: false, arrow: false, hint: null };
  if (cooldown !== null)
    return {
      eligible: false,
      arrow: false,
      hint:
        couldAsk || progress.status === 'cooldown'
          ? { status: 'cooldown', until: cooldown, keyboard }
          : null,
    };
  const idle = progress.status !== 'pending';
  const eligible = idle && couldAsk;
  const arrow = idle && couldPress;
  // An ask not made for a cooldown that has since passed says nothing.
  if (progress.status !== 'idle' && progress.status !== 'cooldown')
    return { eligible, arrow, hint: { ...progress, keyboard } };
  return {
    eligible,
    arrow,
    hint: eligible ? { status: 'eligible', keyboard } : null,
  };
}

/** The text the box is given to show, which is the text the listing's rows are for: an applied question's own, else the committed search text. */
export function boxShows(applied: AppliedAsk | null, search: string): string {
  return applied?.text ?? search;
}

/** The mode the box shows: pending while a question runs, or a further slice of an applied plan's answer is judged; on while its plan is otherwise applied; else off. */
export function askBoxMode({
  applied,
  progress,
  judging = false,
}: {
  applied: boolean;
  progress: AskProgress;
  judging?: boolean;
}): AskBoxMode {
  if (applied) return judging ? 'pending' : 'on';
  return progress.status === 'pending' ? 'pending' : 'off';
}

/**
 * The prefix the offer stands on, kept at its shortest while the offer holds:
 * a text that only adds to it keeps the offer up through its own search.
 * Forgotten once a text has settled some other way (shortened, cleared, a
 * plan applied, rows found); unchanged while one loads, or while an ask of
 * it runs.
 */
export function nextEmptyPrefix(
  prefix: string | null,
  {
    eligible,
    loading,
    search,
  }: { eligible: boolean; loading: boolean; search: string },
): string | null {
  if (eligible)
    return prefix !== null && search.startsWith(prefix) ? prefix : search;
  return loading ? prefix : null;
}

/** Whether a run still in flight is retired by where the URL stands: its text moved off the one asked, or its filters off the set it was asked under (a Back under the run). */
export function runRetired(
  now: { search: string; urlKey: string },
  run: { text: string; urlKey: string },
): boolean {
  return now.search !== run.text || now.urlKey !== run.urlKey;
}

/** Whether a tab's record is a question that only ranked, which a bare URL re-applies (routes/index): a ranking under no filters, so its key is the empty set's. */
export function restoresBare(record: AppliedAsk | null): boolean {
  return record?.ranking != null && record.mergedKey === paramsKey({});
}

/** The plan with its what-they-do part dropped: its filters alone, the sector it named now one of them (it only ranked while there was a ranking), with the set to navigate to; null when nothing would be left to list, so the question is cleared instead. */
export function droppedRanking(
  live: AppliedAsk,
  urlFilters: SearchUrlParams,
): { plan: AppliedAsk; merged: SearchUrlParams } | null {
  const sector = live.ranking?.sector ?? null;
  if (!live.chips.length && sector === null) return null;
  const merged = canonicalSearchParams(
    sector === null ? urlFilters : { ...urlFilters, sicSection: sector },
  );
  return {
    plan: {
      ...live,
      mergedKey: paramsKey(merged),
      chips:
        sector === null
          ? live.chips
          : [...live.chips, ...describeFilters({ sicSection: sector })],
      ranking: null,
      // The trade was named for what they do, which the plan no longer asks.
      trade: undefined,
    },
    merged,
  };
}
