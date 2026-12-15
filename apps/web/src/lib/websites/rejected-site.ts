/**
 * A site judged not to be a company's: taken off its row, out of the search
 * results the row banked, and kept on the row as rejected, so no later walk
 * can choose it again and no later search can bank it again. No I/O.
 *
 * Clearing the URL alone left the site among the banked candidates, and the
 * next walk version chose it again.
 */

import { crowdKey } from './crowded-hosts';

/** What rejecting a site changes on one row. */
export type Rejection = {
  /** The row holds the site, so it goes back to `none`. */
  reset: boolean;
  /** The banked candidates lose a result on the site. */
  stripped: boolean;
  /** The banked candidates without the site; null when the row banks none. */
  candidates: unknown[] | null;
  /** The sites the row keeps as rejected, this one among them. */
  rejectedSites: string[];
};

/** The site a URL is on, compared www-insensitively; null when it is not a URL. */
function siteOf(url: string): string | null {
  try {
    return crowdKey(new URL(url).hostname);
  } catch {
    return null;
  }
}

/** Whether a host, as sites are compared, is the site or one of its subdomains. */
export function isOnSite(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

/** Whether a URL is on the site or one of its subdomains. */
function onSite(url: unknown, site: string): boolean {
  const host = typeof url === 'string' ? siteOf(url) : null;
  return host !== null && isOnSite(host, site);
}

/** The rejected sites a row keeps, as stored; none when it keeps no list. */
export function rejectedSitesOf(stored: unknown): string[] {
  return Array.isArray(stored)
    ? stored.filter((site): site is string => typeof site === 'string')
    : [];
}

/** What rejecting a site changes on a row: off it if the row holds it, out of its banked candidates, and kept as rejected; null when the row already shows all three. */
export function rejectSite(
  row: { url: string | null; candidates: unknown; rejectedSites: unknown },
  rejectedUrl: string,
): Rejection | null {
  const site = siteOf(rejectedUrl);
  if (!site) throw new Error('the rejected site must be a URL');
  const reset = onSite(row.url, site);
  const banked = Array.isArray(row.candidates)
    ? (row.candidates as unknown[])
    : null;
  const kept = banked?.filter((url) => !onSite(url, site)) ?? null;
  const stripped = kept?.length !== banked?.length;
  const recorded = rejectedSitesOf(row.rejectedSites);
  // A subdomain of a site already kept as rejected is covered by it.
  const known = recorded.some((held) => isOnSite(site, held));
  if (!reset && !stripped && known) return null;
  return {
    reset,
    stripped,
    candidates: kept,
    rejectedSites: known ? recorded : [...recorded, site],
  };
}
