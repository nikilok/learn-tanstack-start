/**
 * Download URLs for the Companies House bulk snapshot (BasicCompanyDataAsOneFile).
 * The file is dated the day CH published it, so the download page's names come first.
 */

const SNAPSHOT_DOWNLOAD_BASE = 'https://download.companieshouse.gov.uk';

/** CH's download page; it links only the current snapshot. */
export const SNAPSHOT_INDEX_URL = `${SNAPSHOT_DOWNLOAD_BASE}/en_output.html`;

const SNAPSHOT_NAME = /BasicCompanyDataAsOneFile-\d{4}-\d{2}-\d{2}\.zip/g;

/** Snapshot zip names the download page mentions, newest first. */
export function linkedSnapshotNames(html: string): string[] {
  return [...new Set(html.match(SNAPSHOT_NAME) ?? [])].sort().reverse();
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

/** URLs to try in order: the download page's names, then month-start guesses. */
export function snapshotUrlCandidates(
  now: Date,
  indexHtml: string | null,
): string[] {
  const names = [
    ...(indexHtml ? linkedSnapshotNames(indexHtml) : []),
    ...monthStartSnapshotNames(now),
  ];
  return [...new Set(names)].map((name) => `${SNAPSHOT_DOWNLOAD_BASE}/${name}`);
}
