import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

// The script reads its env when loaded; it only publishes when run as the entry point.
const ENV = {
  RELEASE_PLATFORM: 'mac',
  RELEASE_VERSION: '0.0.0-test',
  BLOB_READ_WRITE_TOKEN: 'test',
  DESKTOP_RELEASE_SECRET: 'test',
};
const saved = Object.fromEntries(
  Object.keys(ENV).map((k) => [k, process.env[k]]),
);
let release: typeof import('./upload-release.ts');

beforeAll(async () => {
  Object.assign(process.env, ENV);
  release = await import('./upload-release.ts');
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// As electron-builder 26 writes it for an Electron 45 app.
const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
  <dict>
    <key>CFBundleShortVersionString</key>
    <string>0.6.0</string>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
  </dict>
</plist>`;

const FEED = `version: 0.6.0
files:
  - url: SponsorSearch-mac-0.6.0-arm64.zip
    sha512: abc==
    size: 123
  - url: SponsorSearch-mac-0.6.0-x64.zip
    sha512: def==
    size: 456
path: SponsorSearch-mac-0.6.0-arm64.zip
sha512: abc==
releaseDate: '2026-12-20T10:00:00.000Z'
`;

/** electron-updater's own test: no update while `os.release()` is below the feed's floor. */
const heldBack = (osRelease: string, floor: string) =>
  Bun.semver.order(osRelease, floor) === -1;

describe('the macOS floor in the update feed', () => {
  test('Electron 45 needs macOS 13: a Monterey Mac is held back, a Ventura Mac is offered it', () => {
    const floor = release.darwinFloor(release.plistMinimum(PLIST));
    expect(floor).toBe('22.0.0');
    expect(heldBack('21.6.0', floor)).toBe(true);
    expect(heldBack('22.1.0', floor)).toBe(false);
  });

  test('the floor is never the macOS number, which would let Monterey (Darwin 21) through', () => {
    expect(release.darwinFloor('13.0')).not.toBe('13.0.0');
    expect(heldBack('21.6.0', '13.0.0')).toBe(false);
  });

  test('maps each whole macOS release to the Darwin version it runs', () => {
    expect(release.darwinFloor('11.0')).toBe('20.0.0');
    expect(release.darwinFloor('12.0')).toBe('21.0.0');
    expect(release.darwinFloor('13')).toBe('22.0.0');
    expect(release.darwinFloor('15.0.0')).toBe('24.0.0');
    expect(release.darwinFloor('26.0')).toBe('25.0.0');
  });

  test('a floor it cannot map exactly throws rather than guess', () => {
    for (const v of ['13.5', '10.15', '16.0', '', 'thirteen']) {
      expect(() => release.darwinFloor(v)).toThrow();
    }
  });

  test('an Info.plist without a floor throws, so the leg stops before publishing', () => {
    expect(() =>
      release.plistMinimum('<plist><dict></dict></plist>'),
    ).toThrow();
  });

  test('the floor lands as a top-level string and the rest of the feed is untouched', () => {
    const out = release.withMinimumSystemVersion(FEED, '22.0.0');
    const before = Bun.YAML.parse(FEED) as Record<string, unknown>;
    const after = Bun.YAML.parse(out) as Record<string, unknown>;
    expect(after.minimumSystemVersion).toBe('22.0.0');
    const { minimumSystemVersion: _, ...rest } = after;
    expect(rest).toEqual(before);
  });

  test('a feed that already names a floor gets this one, once', () => {
    const once = release.withMinimumSystemVersion(FEED, '21.0.0');
    const out = release.withMinimumSystemVersion(once, '22.0.0');
    expect(out.match(/^minimumSystemVersion:/gm)).toHaveLength(1);
    expect(
      (Bun.YAML.parse(out) as Record<string, unknown>).minimumSystemVersion,
    ).toBe('22.0.0');
  });

  test('an indented key of the same name is not mistaken for the top-level one', () => {
    const nested = `${FEED}extra:\n  minimumSystemVersion: '1.0.0'\n`;
    const after = Bun.YAML.parse(
      release.withMinimumSystemVersion(nested, '22.0.0'),
    ) as {
      minimumSystemVersion: string;
      extra: { minimumSystemVersion: string };
    };
    expect(after.minimumSystemVersion).toBe('22.0.0');
    expect(after.extra.minimumSystemVersion).toBe('1.0.0');
  });
});
