/**
 * Download URLs for the Companies House bulk snapshot (BasicCompanyDataAsOneFile).
 * The file is dated the day CH published it, so the download page's names are tried as well as month-start guesses.
 */

const SNAPSHOT_DOWNLOAD_BASE = 'https://download.companieshouse.gov.uk';

/** CH's download page; it links only the current snapshot. */
export const SNAPSHOT_INDEX_URL = `${SNAPSHOT_DOWNLOAD_BASE}/en_output.html`;

const SNAPSHOT_NAME = /BasicCompanyDataAsOneFile-\d{4}-\d{2}-\d{2}\.zip/g;

/** Unique names, newest first; the fixed-width date makes name order date order. */
function newestFirst(names: Iterable<string>): string[] {
  return [...new Set(names)].sort().reverse();
}

/** Snapshot zip names the download page mentions, newest first. */
export function linkedSnapshotNames(html: string): string[] {
  return newestFirst(html.match(SNAPSHOT_NAME) ?? []);
}

/** Month-start names for the current and previous UTC month. */
export function monthStartSnapshotNames(now: Date): string[] {
  return [0, 1].map((offset) => {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1),
    );
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    return `BasicCompanyDataAsOneFile-${d.getUTCFullYear()}-${month}-01.zip`;
  });
}

/** URLs to try, newest first: the download page's names and month-start guesses together. */
export function snapshotUrlCandidates(
  now: Date,
  indexHtml: string | null,
): string[] {
  return newestFirst([
    ...(indexHtml ? linkedSnapshotNames(indexHtml) : []),
    ...monthStartSnapshotNames(now),
  ]).map((name) => `${SNAPSHOT_DOWNLOAD_BASE}/${name}`);
}
