/**
 * Uploads this platform's electron-builder artifacts to Vercel Blob and records
 * the release in the DB via POST /api/releases. Run once per matrix platform in
 * the desktop release workflow, after `electron-builder --publish never`.
 *
 * Page installers (dmg/exe/deb/rpm/AppImage) go to a permanent per-asset GUID
 * path: downloads/<platform>/<guid>/<version>/<file>. The guid is timestamp-prefixed
 * (build stamp + random) so re-releasing an existing version lands in a fresh,
 * sortable folder and never overwrites prior uploads. The electron-updater feed
 * (latest*.yml, .blockmap, the universal zip, the user nsis, the AppImage) is
 * mirrored to the overwritten downloads/latest/ path — UNLESS RELEASE_SKIP_FEED=true
 * (a re-release of a non-latest version, so the live feed must not be downgraded).
 *
 * Env: RELEASE_PLATFORM, RELEASE_VERSION, BLOB_READ_WRITE_TOKEN,
 *      DESKTOP_RELEASE_SECRET, SITE_URL (optional; default the prod domain),
 *      RELEASE_NOTES (optional markdown, rendered on /download),
 *      RELEASE_SKIP_FEED (optional; 'true' skips the downloads/latest/ mirror).
 */
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { put } from '@vercel/blob';

/** Reads a required env var or exits non-zero. */
function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`[upload-release] missing env ${name}`);
    process.exit(1);
  }
  return v;
}

const PLATFORM = requireEnv('RELEASE_PLATFORM');
const VERSION = requireEnv('RELEASE_VERSION');
const TOKEN = requireEnv('BLOB_READ_WRITE_TOKEN');
const SECRET = requireEnv('DESKTOP_RELEASE_SECRET');
const SITE = process.env.SITE_URL ?? 'https://sponsorsearch.co.uk';
const NOTES = (process.env.RELEASE_NOTES ?? '').trim();
const SKIP_FEED = process.env.RELEASE_SKIP_FEED === 'true';
const DIST = fileURLToPath(new URL('../dist', import.meta.url));

// Compact UTC build stamp (YYYYMMDDHHMMSS) folded into each asset's guid: re-releases
// of the same version get a fresh, sortable folder and never overwrite prior uploads.
// The Nitro download route requires exactly 4 path segments, so the stamp can't be its
// own segment — it rides in the guid (23 chars total, within the varchar(32) column).
const BUILD_STAMP = new Date()
  .toISOString()
  .replace(/[-:T.]/g, '')
  .slice(0, 14);

// Mirrors DESKTOP_FORMATS in apps/web/src/api/desktopPlatforms.ts (a cross-package
// import from this standalone CI script isn't worth the coupling) — keep in sync.
const FORMAT_BY_EXT: Record<string, string> = {
  dmg: 'dmg',
  exe: 'exe',
  deb: 'deb',
  rpm: 'rpm',
  appimage: 'appimage',
};

type Asset = {
  platform: string;
  arch: string;
  format: string;
  installScope: string;
  guid: string;
  fileName: string;
  url: string;
  size: number;
};

/** {arch, format, installScope} parsed from an artifact filename (arch null when no marker — never guessed). */
function parse(file: string): {
  arch: string | null;
  format: string | null;
  installScope: string;
} {
  const lower = file.toLowerCase();
  const ext = lower.split('.').pop() ?? '';
  const format = FORMAT_BY_EXT[ext] ?? null;
  const arch = /arm64|aarch64/.test(lower)
    ? 'arm64'
    : /universal/.test(lower)
      ? 'universal'
      : /x64|x86_64|amd64/.test(lower)
        ? 'x64'
        : null;
  const installScope = /-system/.test(lower)
    ? 'system'
    : /-user/.test(lower)
      ? 'user'
      : '';
  return { arch, format, installScope };
}

/** True for artifacts electron-updater needs in the stable latest/ feed. */
function isFeedArtifact(file: string): boolean {
  const l = file.toLowerCase();
  // Only the updater's own channel files — NOT every .yml: electron-builder drops
  // builder-debug.yml (runner paths, build config) into dist/, which must never
  // reach the public feed.
  if (l.endsWith('.yml')) return /^latest.*\.yml$/.test(l);
  if (l.endsWith('.blockmap')) return true;
  if (PLATFORM === 'mac' && l.endsWith('.zip')) return true;
  if (PLATFORM === 'win' && l.endsWith('-user.exe')) return true;
  if (PLATFORM === 'linux' && l.endsWith('.appimage')) return true;
  return false;
}

/** The app's `LSMinimumSystemVersion` from an XML Info.plist; throws when it has none. */
export function plistMinimum(plist: string): string {
  const m =
    /<key>LSMinimumSystemVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(
      plist,
    );
  if (!m) throw new Error('no LSMinimumSystemVersion in Info.plist');
  return m[1].trim();
}

/**
 * The Darwin version `os.release()` reports on that macOS, the scale electron-updater compares a
 * feed's `minimumSystemVersion` against: macOS 11–15 run Darwin 20–24, and from macOS 26 the two
 * run one apart. Only whole releases map exactly, so a floor like 13.5 throws rather than guess.
 */
export function darwinFloor(macos: string): string {
  const m = /^(\d+)(?:\.0){0,2}$/.exec(macos.trim());
  const major = m ? Number(m[1]) : Number.NaN;
  if (!m || major < 11 || (major > 15 && major < 26)) {
    throw new Error(`cannot map macOS ${macos} to a Darwin version`);
  }
  return `${major >= 26 ? major - 1 : major + 9}.0.0`;
}

/**
 * `latest-mac.yml` with its top-level `minimumSystemVersion` set. electron-updater offers no update
 * to a Mac below it, so a Mac too old for a new Electron keeps the build it can run instead of
 * updating into one macOS refuses to open; electron-builder sets the floor in Info.plist only.
 */
export function withMinimumSystemVersion(yml: string, darwin: string): string {
  const line = `minimumSystemVersion: '${darwin}'`;
  const key = /^minimumSystemVersion:.*$/m;
  return key.test(yml) ? yml.replace(key, line) : `${yml.trimEnd()}\n${line}\n`;
}

/** The Darwin floor every mac app in dist declares; exits when there is none or they disagree. */
async function macFeedFloor(): Promise<string> {
  const floors = new Set<string>();
  for (const dir of await readdir(DIST)) {
    if (!dir.startsWith('mac')) continue;
    for (const bundle of await readdir(join(DIST, dir)).catch(() => [])) {
      if (!bundle.endsWith('.app')) continue;
      const plist = await readFile(
        join(DIST, dir, bundle, 'Contents', 'Info.plist'),
        'utf8',
      );
      floors.add(darwinFloor(plistMinimum(plist)));
    }
  }
  if (floors.size !== 1) {
    console.error(
      `[upload-release] expected one macOS floor across the mac apps, found: ${[...floors].join(', ') || 'none'}`,
    );
    process.exit(1);
  }
  return [...floors][0];
}

async function main() {
  const files = await readdir(DIST);
  const assets: Asset[] = [];
  // Read before anything is published, so a leg with no floor stops with nothing half-done.
  const macFloor =
    PLATFORM === 'mac' && !SKIP_FEED ? await macFeedFloor() : null;

  for (const file of files) {
    const { arch, format, installScope } = parse(file);
    if (!format) continue; // not a page installer
    if (!arch) {
      // A guessed arch mislabels installers on /download (the universal-exe
      // collision class) — naming drift must fail the leg loudly instead.
      console.error(`[upload-release] cannot parse arch from: ${file}`);
      process.exit(1);
    }
    const guid = `${BUILD_STAMP}-${randomBytes(4).toString('hex')}`;
    const body = await readFile(join(DIST, file));
    const path = `downloads/${PLATFORM}/${guid}/${VERSION}/${file}`;
    await put(path, body, {
      access: 'public',
      addRandomSuffix: false,
      token: TOKEN,
    });
    assets.push({
      platform: PLATFORM,
      arch,
      format,
      installScope,
      guid,
      fileName: file,
      url: `${SITE}/${path}`,
      size: body.length,
    });
    console.log(
      `[upload-release] versioned: ${file} (${arch} ${format} ${installScope || '-'})`,
    );
  }

  // Bail BEFORE mirroring the update feed — a build with no recognized installer
  // (naming drift / partial failure) must not overwrite the live downloads/latest/
  // feed with a broken/mismatched one.
  if (assets.length === 0) {
    console.error('[upload-release] no page installers found in dist/');
    process.exit(1);
  }

  // Record BEFORE mirroring the update feed: if the registry never accepts this
  // release, live updaters must keep the old feed — never a phantom update to a
  // build with no desktop_releases row.
  const payload = JSON.stringify({
    version: VERSION,
    assets,
    // /api/releases COALESCE-preserves notes: null (an empty per-OS re-release) keeps
    // the release's existing notes; a real value overwrites. Bump matrix jobs all send
    // the same notes, so they still converge.
    notes: NOTES || null,
  });
  // Retry transient failures (429/5xx/network/hang) — dying here after every
  // blob already uploaded burns the whole leg.
  const MAX_ATTEMPTS = 3;
  let res: Response | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      res = await fetch(`${SITE}/api/releases`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-desktop-release-secret': SECRET,
        },
        body: payload,
        // A hung socket becomes a retriable failure instead of a stalled leg.
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status < 500 && res.status !== 429) break;
      console.error(
        `[upload-release] record attempt ${attempt}: ${res.status}`,
      );
    } catch (err) {
      res = null;
      console.error(`[upload-release] record attempt ${attempt} threw`, err);
    }
    if (attempt < MAX_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, attempt * 5000));
    }
  }
  if (!res) {
    console.error('[upload-release] record failed: every attempt threw');
    process.exit(1);
  }
  // withSecret answers a neutral 202 to a bad secret (deliberately no auth signal),
  // so res.ok is NOT success — only an authenticated 200 { ok, releaseId } is.
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    releaseId?: number;
  } | null;
  if (res.status !== 200 || !body?.ok) {
    const hint =
      res.status === 202
        ? ' (neutral auth response — DESKTOP_RELEASE_SECRET likely mismatched between GitHub and Vercel)'
        : '';
    console.error(
      `[upload-release] record failed: ${res.status} ${JSON.stringify(body)}${hint}`,
    );
    process.exit(1);
  }
  console.log(
    `[upload-release] recorded ${assets.length} ${PLATFORM} asset(s) for ${VERSION} (release ${body.releaseId})`,
  );

  // Skip the overwritten update feed when re-releasing a non-latest version — the DB
  // still records the download, but live auto-updaters must not be pointed backwards.
  if (SKIP_FEED) {
    console.log(
      '[upload-release] RELEASE_SKIP_FEED=true — leaving downloads/latest/ untouched (no updater downgrade)',
    );
    return;
  }
  for (const file of files) {
    if (!isFeedArtifact(file)) continue;
    const raw = await readFile(join(DIST, file));
    const floored = macFloor !== null && file === 'latest-mac.yml';
    const feedBody = floored
      ? withMinimumSystemVersion(raw.toString('utf8'), macFloor)
      : raw;
    await put(`downloads/latest/${file}`, feedBody, {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      token: TOKEN,
    });
    console.log(
      `[upload-release] feed: ${file}${floored ? ` (minimumSystemVersion ${macFloor})` : ''}`,
    );
  }
}

// Imported by its tests, so it publishes only when run as the entry point.
if (import.meta.main) {
  main().catch((err) => {
    console.error('[upload-release] failed', err);
    process.exit(1);
  });
}
