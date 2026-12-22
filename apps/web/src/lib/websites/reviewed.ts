/**
 * A reviewed site: one of a search row's banked results, accepted for the
 * company where no proof reached it. The list, the row and the homepage are
 * checked here; a site that passes lands as `reviewed`. A list may instead
 * confirm the site a row already holds, which is then marked on the row and
 * changes nothing else of it. No I/O.
 */

import { hostNamer } from './company-naming';
import { MAX_CANDIDATES, siteOrigins } from './discover';
import { visibleText } from './extract';
import { namedUrlOf } from './named-url';
import { isSameSite, normaliseWebsiteUrl, siteOf } from './normalise-url';
import {
  isAggregatorHost,
  looksChallenged,
  looksPlaceholder,
} from './page-signals';
import { REVIEWED_URL_EVIDENCE } from './publishable';
import { isRejected } from './rejected-site';

/** One reviewed site, as the list gives it. */
export type ReviewedEntry = {
  companyNumber: string;
  /** The site's origin, as a row stores one; in a confirming list, the address the row holds. */
  url: string;
  /** A page of the site to link to instead of its home, or null. */
  linkUrl: string | null;
  /** Why the site was accepted. Kept with the list: never stored, never printed. */
  fact: string;
};

/** A listed company's row and names, as read. */
export type ReviewedRow = {
  source: string;
  status: string;
  evidence: string;
  url: string | null;
  /** The url a review confirmed on the row, or null. */
  reviewedUrl: string | null;
  /** The link page the row holds, or null. */
  linkUrl: string | null;
  /** The sites the row keeps as rejected by hand. */
  rejectedSites: string[];
  /** Banked search results, in rank order. */
  candidates: unknown;
  /** Companies House status; null when no profile is held. */
  companyStatus: string | null;
  companyName: string;
  sponsorNames: string[];
};

/** Why a listed site is not written, read off its row. */
export type RowRefusal =
  | 'not_search'
  | 'taken'
  | 'inactive'
  | 'not_stored'
  | 'not_named';

/** Why the site a row holds is not confirmed, read off its row. */
export type ConfirmRefusal =
  | 'not_held'
  | 'inactive'
  | 'moved'
  | 'rejected'
  | 'confirmed';

/** Why a listed site is held, read off its homepage. */
export type PageHold =
  | 'unread'
  | 'directory'
  | 'served_elsewhere'
  | 'holding_page'
  | 'thin';

/** A fetched page, or that it could not be read. */
export type ReviewedPage =
  | { ok: true; url: string; html: string }
  | { ok: false };

/** What is written for a site that passes. */
export type ReviewedWrite = { url: string; linkUrl: string | null };

/** Longest link a list may carry. */
const MAX_LINK_LENGTH = 500;

/** Least visible text a homepage carries to count as read. */
export const MIN_READ_CHARS = 300;

/** Whether a url is a site's origin in the form a row stores: `https://host`, no path. */
function isStoredOrigin(url: string): boolean {
  if (normaliseWebsiteUrl(url) !== url) return false;
  try {
    return new URL(url).origin === url;
  } catch {
    return false;
  }
}

/** Whether a url is an address in the form a row stores one: a web address as normalising writes it, on either scheme. */
function isStoredAddress(url: string): boolean {
  const normalised = normaliseWebsiteUrl(url);
  return normalised !== null && normalised === url.replace(/^http:/, 'https:');
}

/** Whether a link is a page below an address, on its origin: a path only, no query or fragment, written as it resolves. */
export function isPageOf(url: string, link: string): boolean {
  if (link.length > MAX_LINK_LENGTH || /[\s?#]/.test(link)) return false;
  if (!link.startsWith(`${url}/`) || link === `${url}/`) return false;
  try {
    const page = new URL(link);
    // A dot segment, plain or encoded, resolves to a page outside the address.
    return (
      page.origin === new URL(url).origin &&
      page.origin + page.pathname === link
    );
  } catch {
    return false;
  }
}

/** Whether a list item has an entry's fields, the optional one absent or of its type. */
function isEntry(item: unknown): item is {
  companyNumber: string;
  url: string;
  linkUrl?: string | null;
  fact: string;
} {
  const entry = item as Record<string, unknown> | null;
  return (
    typeof entry?.companyNumber === 'string' &&
    typeof entry.url === 'string' &&
    typeof entry.fact === 'string' &&
    (entry.linkUrl === undefined ||
      entry.linkUrl === null ||
      typeof entry.linkUrl === 'string')
  );
}

/** Why an entry cannot be written, or null when it can; a confirming entry names the address its row holds. */
function refusal(entry: ReviewedEntry, confirming: boolean): string | null {
  if (entry.companyNumber.trim() === '') return 'companyNumber is empty';
  if (confirming && !isStoredAddress(entry.url)) {
    return 'url must be an address as a row stores it';
  }
  if (!confirming && !isStoredOrigin(entry.url)) {
    return 'url must be a site origin as a row stores it, https://host';
  }
  if (entry.linkUrl !== null && !isPageOf(entry.url, entry.linkUrl)) {
    return 'linkUrl must be a page of the site, a path below url';
  }
  if (entry.fact.trim() === '') return 'fact is empty';
  return null;
}

/** The list as given, or why it cannot run; an entry at fault is named by its place in the list, never by its company. */
export function parseReviewed(json: unknown): ReviewedEntry[] | string {
  return parseList(json, false);
}

/** A list confirming the sites its rows hold, or why it cannot run. */
export function parseConfirmed(json: unknown): ReviewedEntry[] | string {
  return parseList(json, true);
}

/** Either kind of list as given, or why it cannot run. */
function parseList(
  json: unknown,
  confirming: boolean,
): ReviewedEntry[] | string {
  if (!Array.isArray(json) || !json.every(isEntry)) {
    return 'the list must be [{ companyNumber, url, linkUrl?, fact }]';
  }
  // Each write is guarded on one snapshot of the row.
  if (new Set(json.map((e) => e.companyNumber)).size < json.length) {
    return 'a company is listed twice';
  }
  const entries = json.map(({ companyNumber, url, linkUrl, fact }) => ({
    companyNumber,
    url,
    linkUrl: linkUrl ?? null,
    fact,
  }));
  for (const [index, entry] of entries.entries()) {
    const why = refusal(entry, confirming);
    if (why) return `entry ${index + 1}: ${why}`;
  }
  return entries;
}

/** A row's banked results as strings; none when it banks no list. */
function banked(candidates: unknown): string[] {
  return Array.isArray(candidates)
    ? candidates.filter((c): c is string => typeof c === 'string')
    : [];
}

/** Whether a site is one of the row's own banked results, among those a pass reads. */
function isStored(
  row: ReviewedRow,
  url: string,
  crowdedHosts: ReadonlySet<string>,
): boolean {
  return siteOrigins(banked(row.candidates), crowdedHosts)
    .slice(0, MAX_CANDIDATES)
    .some((origin) => normaliseWebsiteUrl(origin) === url);
}

/** Why a listed site may not be written to its row as stored, or null when it may. */
export function refusalOf(
  row: ReviewedRow,
  entry: ReviewedEntry,
  crowdedHosts: ReadonlySet<string>,
): RowRefusal | null {
  if (row.source !== 'search') return 'not_search';
  // Only a row no site and no evidence has reached.
  if (row.status !== 'none' || row.evidence !== 'none' || row.url !== null) {
    return 'taken';
  }
  if (row.companyStatus !== 'active') return 'inactive';
  if (!isStored(row, entry.url, crowdedHosts)) return 'not_stored';
  const named = namedUrlOf({
    url: entry.url,
    companyName: row.companyName,
    sponsorNames: row.sponsorNames,
  });
  return named === null ? 'not_named' : null;
}

/** Why the site a row holds may not be confirmed as listed, or null when it may. */
export function confirmRefusalOf(
  row: ReviewedRow,
  entry: ReviewedEntry,
): ConfirmRefusal | null {
  // Only a live row at a tier a review confirms.
  if (
    row.status !== 'verified' ||
    !(REVIEWED_URL_EVIDENCE as string[]).includes(row.evidence)
  ) {
    return 'not_held';
  }
  if (row.companyStatus !== 'active') return 'inactive';
  if (row.url === null || !isSameSite(row.url, entry.url)) return 'moved';
  // A site rejected by hand stays rejected, whatever a later review says.
  if (isRejected(row.url, row.rejectedSites)) return 'rejected';
  return row.reviewedUrl === row.url ? 'confirmed' : null;
}

/** A url's host as a site is compared (siteOf); '' when it will not parse. */
export function siteHost(url: string): string {
  try {
    return siteOf(new URL(url).hostname);
  } catch {
    return '';
  }
}

/** A url's path as two pages are compared: lower case, without a trailing slash; '' for a site's root or a url that will not parse. */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname.replace(/\/+$/, '').toLowerCase();
  } catch {
    return '';
  }
}

/** Whether a page was served on an address's site, at the address or below it; any page of the site when the address is its root. */
export function servedAt(address: string, served: string): boolean {
  const host = siteHost(served);
  if (!host || host !== siteHost(address)) return false;
  // A port is part of where an address goes; a scheme's own port reads as none.
  if (new URL(address).port !== new URL(served).port) return false;
  const at = pathOf(address);
  const page = pathOf(served);
  // A root's path is '', so every page of the site is below it.
  return page === at || page.startsWith(`${at}/`);
}

/** Why a page's text is not one to link to, or null when it reads as a page. */
function textHold(text: string): 'unread' | 'holding_page' | 'thin' | null {
  if (looksChallenged(text)) return 'unread';
  if (looksPlaceholder(text)) return 'holding_page';
  if (text.replace(/\s+/g, ' ').trim().length < MIN_READ_CHARS) return 'thin';
  return null;
}

/** Why a listed site is held on its homepage as fetched, or null when the page is a site to link to. */
export function holdOf(
  row: Pick<ReviewedRow, 'companyName' | 'sponsorNames'>,
  page: ReviewedPage,
): PageHold | null {
  if (!page.ok) return 'unread';
  const host = siteHost(page.url);
  if (host && isAggregatorHost(host)) return 'directory';
  // The served host: a named domain that forwards elsewhere serves another's page.
  if (!host || !hostNamer(row)(host)) return 'served_elsewhere';
  return textHold(visibleText(page.html));
}

/** Why the site a row holds is held on its page as fetched, or null when the page is a site to link to. */
export function confirmHoldOf(
  url: string,
  page: ReviewedPage,
): PageHold | null {
  if (!page.ok) return 'unread';
  const host = siteHost(page.url);
  if (host && isAggregatorHost(host)) return 'directory';
  // An address that forwards to another site, or to another page of its own, serves a page nobody reviewed.
  if (!servedAt(url, page.url)) return 'served_elsewhere';
  return textHold(visibleText(page.html));
}

/** Whether a listed link page, as fetched, is a page of the site worth linking to. */
export function linkHolds(url: string, page: ReviewedPage): boolean {
  return (
    page.ok &&
    servedAt(url, page.url) &&
    textHold(visibleText(page.html)) === null
  );
}
