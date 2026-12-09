// What the browser and the server agree on about the limit on company pages:
// how a view refused for it is answered, the error a page's load fails with,
// and how the wait is said.

import { askAgainWhen as timeAndDay } from '../ask/cooldown';

/** How long a window of views runs, and how long a subject waits once its views have used up its allowance in one. */
export const VIEW_WINDOW_SECONDS = 24 * 60 * 60;

/**
 * How long a document keeps a company page it has read, and that page's extras: the window's
 * length, so a return to the page within it reads nothing again and counts no view. A reload, or
 * another tab, reads it afresh.
 */
export const PAGE_KEPT_MS = VIEW_WINDOW_SECONDS * 1000;

/** What a view refused for the limit is answered with: when more can be opened, in epoch milliseconds. */
export type ViewLimited = { status: 'limited'; until: number };

/** A company page's data call refused for the limit: the page says when more can be opened. */
export class PageLimitError extends Error {
  /** When more pages can be opened, in epoch milliseconds. */
  readonly until: number;

  constructor(until: number) {
    super('Page limit reached');
    this.name = 'PageLimitError';
    this.until = until;
  }
}

/** When more pages can be opened, read from the error a page's load failed with; null for any other failure. */
export function limitedUntil(error: unknown): number | null {
  if (!(error instanceof Error) || error.name !== 'PageLimitError') return null;
  const { until } = error as { until?: unknown };
  return typeof until === 'number' && Number.isFinite(until) ? until : null;
}

/**
 * What an agent's tool answers where a company's details were refused for the
 * limit: that it is the limit and no missing record, and the instant more
 * can be loaded, so the agent does not ask again before it.
 */
export function limitToolNote(until: number): string {
  return `Company details could not be loaded: the limit for company pages has been reached. This is not a missing record. More can be loaded after ${new Date(until).toISOString()}; a request before then is refused.`;
}

type When = { locale?: string; timeZone?: string };

/**
 * What a visitor reads where a company page would have opened, while the
 * limit holds: the day is named, never counted from now, so a page left open
 * still reads true.
 */
export function limitNotice(
  until: number,
  when: When = {},
): { title: string; detail: string } {
  return {
    title: 'That’s the limit for company pages for now',
    detail: `You can open more after ${timeAndDay(until, when)}. Search still works in the meantime.`,
  };
}
