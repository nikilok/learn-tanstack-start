import { describe, expect, setSystemTime, test } from 'bun:test';

import type { RevalidateResult } from './revalidate.ts';
import { awaitsSecondRead } from './revalidate.ts';
import { secondReadCap } from './sql.ts';
import { pageShowsCompanyNumber } from './stated-numbers.ts';
import type { FetchedPage, SweepConfig, SweepDeps, SweepRow } from './sweep.ts';
import {
  describeFailures,
  SYSTEMIC_FAILURE_STREAK,
  sweepWebsites,
} from './sweep.ts';

const row = (over: Partial<SweepRow> = {}): SweepRow => ({
  companyNumber: '03260168',
  url: 'https://www.example.co.uk',
  status: 'verified',
  evidence: 'registry',
  failureCount: 0,
  postcode: 'SW1A 1AA',
  everChecked: false,
  evidenceUrl: null,
  confidence: '0.950',
  companyName: 'ACME WIDGETS LIMITED',
  sponsorNames: [],
  registerTowns: [],
  locality: null,
  pinned: false,
  verifiedDaysAgo: null,
  ...over,
});

const config = (over: Partial<SweepConfig> = {}): SweepConfig => ({
  maxRows: 10,
  delayMs: 0,
  maxDisclosurePaths: 2,
  dryRun: false,
  logRows: false,
  ...over,
});

const live = (url: string, html = ''): FetchedPage => ({
  ok: true,
  url,
  html,
  attemptedUrl: url,
});

type Harness = {
  deps: SweepDeps;
  applied: { row: SweepRow; result: unknown }[];
  fetchedPaths: string[];
  logs: string[];
};

function harness(
  over: Partial<SweepDeps> & { rows?: SweepRow[] } = {},
): Harness {
  const applied: Harness['applied'] = [];
  const fetchedPaths: string[] = [];
  const logs: string[] = [];
  const rows = over.rows ?? [row()];
  const deps: SweepDeps = {
    selectRows: async () => rows,
    fetchSite: async (url) => live(url),
    fetchPage: async (url) => {
      fetchedPaths.push(url);
      return { ok: false, reason: 'http_error', attemptedUrl: url };
    },
    hasCompanyNumber: () => false,
    hasPostcode: () => false,
    applyResult: async (r, result) => {
      applied.push({ row: r, result });
      return true;
    },
    sleep: async () => {},
    log: (m) => logs.push(m),
    ...over,
  };
  return { deps, applied, fetchedPaths, logs };
}

describe('sweepWebsites', () => {
  test('stamps every selected row, whatever the outcome', async () => {
    const h = harness({ rows: [row(), row({ companyNumber: '09999999' })] });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.selected).toBe(2);
    expect(summary.updated).toBe(2);
    expect(h.applied).toHaveLength(2);
  });

  test('does not probe disclosure paths when the homepage carries the number', async () => {
    const h = harness({
      fetchSite: async (url) => live(url, 'Company No. 03260168'),
      hasCompanyNumber: () => true,
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.fetchedPaths).toHaveLength(0);
    expect(summary.disclosureFetches).toBe(0);
    expect(summary.promoted).toBe(1);
  });

  test('probes disclosure paths when the homepage does not', async () => {
    const h = harness();
    await sweepWebsites(config({ maxDisclosurePaths: 2 }), h.deps);
    expect(h.fetchedPaths).toEqual([
      'https://www.example.co.uk/privacy',
      'https://www.example.co.uk/privacy-policy',
    ]);
  });

  test('stops probing as soon as a disclosure page carries the number', async () => {
    const probed: string[] = [];
    const h = harness({
      fetchPage: async (url) => {
        probed.push(url);
        return live(url, 'Company No. 03260168');
      },
      hasCompanyNumber: (html) => html.includes('03260168'),
    });
    const summary = await sweepWebsites(
      config({ maxDisclosurePaths: 4 }),
      h.deps,
    );
    expect(probed).toEqual(['https://www.example.co.uk/privacy']);
    expect(summary.disclosureFetches).toBe(1);
    expect(summary.promoted).toBe(1);
  });

  test('with the shipped check, digit groups in statutory wording promote and a phone number does not', async () => {
    const evidenceAfter = async (footer: string) => {
      const h = harness({
        rows: [row({ evidence: 'postcode_on_page', everChecked: true })],
        fetchSite: async (url) => live(url, `<footer>${footer}</footer>`),
        hasCompanyNumber: pageShowsCompanyNumber,
      });
      await sweepWebsites(config(), h.deps);
      return (h.applied[0].result as { evidence: string }).evidence;
    };
    expect(await evidenceAfter('Acme Ltd. Company No. 0326 0168')).toBe(
      'crn_on_page',
    );
    expect(await evidenceAfter('Call us: 020 0326 0168')).toBe(
      'postcode_on_page',
    );
  });

  test('never re-probes a row that already has the number on file', async () => {
    // The proof cannot change, so later passes only need liveness. Re-probing
    // would multiply the request count across the whole table every run.
    const h = harness({ rows: [row({ evidence: 'crn_on_page' })] });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.fetchedPaths).toHaveLength(0);
    expect(summary.disclosureFetches).toBe(0);
  });

  test('probes on the first pass only, not on every pass forever', async () => {
    // Measured at ~1.6 extra fetches per row. Without this gate a row whose
    // legal pages carry no number keeps paying that cost every run to re-learn
    // the same negative — across the whole table, every night.
    const first = harness({ rows: [row({ everChecked: false })] });
    const a = await sweepWebsites(config(), first.deps);
    expect(a.disclosureFetches).toBeGreaterThan(0);

    const later = harness({ rows: [row({ everChecked: true })] });
    const b = await sweepWebsites(config(), later.deps);
    expect(b.disclosureFetches).toBe(0);
    expect(later.fetchedPaths).toHaveLength(0);
  });

  test('counts a dead row without writing a bad url', async () => {
    const h = harness({
      rows: [row({ status: 'unreachable', failureCount: 2 })],
      fetchSite: async (url) => ({
        ok: false,
        reason: 'dns_or_refused',
        attemptedUrl: url,
      }),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.dead).toBe(1);
    expect(summary.live).toBe(0);
  });

  test('counts robots-blocked separately from dead', async () => {
    const h = harness({
      fetchSite: async (url) => ({
        ok: false,
        reason: 'blocked_by_robots',
        attemptedUrl: url,
      }),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.robotsBlocked).toBe(1);
    expect(summary.dead).toBe(0);
  });

  test('counts a variant adoption', async () => {
    const h = harness({
      fetchSite: async () => ({
        ok: true,
        url: 'https://example.co.uk',
        html: '',
        attemptedUrl: 'https://example.co.uk',
      }),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.adoptedVariant).toBe(1);
  });

  test('writes nothing on a dry run but still reports what it would do', async () => {
    const h = harness();
    const summary = await sweepWebsites(
      config({ dryRun: true, logRows: true }),
      h.deps,
    );
    expect(h.applied).toHaveLength(0);
    expect(summary.updated).toBe(0);
    expect(summary.selected).toBe(1);
    expect(h.logs.some((l) => l.includes('[dry]'))).toBe(true);
  });

  test('a row that throws is counted and does not abort the slice', async () => {
    let call = 0;
    const h = harness({
      rows: [row(), row({ companyNumber: '09999999' })],
      fetchSite: async (url) => {
        call++;
        if (call === 1) throw new Error('boom');
        return live(url);
      },
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.errored).toBe(1);
    expect(summary.updated).toBe(1);
  });

  test('a rejected write counts as a lock miss, not an update', async () => {
    const h = harness({ applyResult: async () => false });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.lockMissed).toBe(1);
    expect(summary.updated).toBe(0);
  });

  test('paces between rows but not before the first', async () => {
    const sleeps: number[] = [];
    const h = harness({
      rows: [row(), row({ companyNumber: '09999999' })],
      hasCompanyNumber: () => true,
      fetchSite: async (url) => live(url, 'x'),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await sweepWebsites(config({ delayMs: 250 }), h.deps);
    expect(sleeps).toEqual([250]);
  });
});

describe('sweepWebsites — hardening', () => {
  test('stops the run once nothing is reachable, before committing the rest', async () => {
    // A runner with broken egress fails every fetch, and each row is committed
    // as it goes — a check at the END would diagnose it correctly with 900
    // demotions already written and sorted to the back of the cursor.
    const rows = Array.from({ length: 60 }, (_, i) =>
      row({ companyNumber: String(i).padStart(8, '0') }),
    );
    const h = harness({
      rows,
      fetchSite: async (url) => ({
        ok: false,
        reason: 'dns_or_refused',
        attemptedUrl: url,
      }),
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary.systemicAbort).toBe(true);
    expect(summary.updated).toBeLessThan(rows.length);
    expect(summary.updated).toBeLessThanOrEqual(SYSTEMIC_FAILURE_STREAK);
  });

  test('does not abort when failures are interleaved with successes', async () => {
    let n = 0;
    const rows = Array.from({ length: 60 }, (_, i) =>
      row({ companyNumber: String(i).padStart(8, '0') }),
    );
    const h = harness({
      rows,
      hasCompanyNumber: () => true,
      fetchSite: async (url) => {
        n++;
        return n % 5 === 0
          ? { ok: false, reason: 'dns_or_refused', attemptedUrl: url }
          : { ok: true, url, html: 'x', attemptedUrl: url };
      },
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary.systemicAbort).toBe(false);
    expect(summary.updated).toBe(60);
  });

  test('probes a franchise row against its own directory, not the franchisor', async () => {
    // 665 stored URLs carry a load-bearing path; probing the origin spends the
    // whole disclosure budget on the national site.
    const probed: string[] = [];
    const h = harness({
      rows: [row({ url: 'https://www.caremark.co.uk/arun' })],
      fetchSite: async (url) => live(url, ''),
      fetchPage: async (url) => {
        probed.push(url);
        return { ok: false, reason: 'http_error', attemptedUrl: url };
      },
    });
    await sweepWebsites(config({ maxDisclosurePaths: 2 }), h.deps);
    expect(probed).toEqual([
      'https://www.caremark.co.uk/arun/privacy',
      'https://www.caremark.co.uk/arun/privacy-policy',
    ]);
  });
});

describe('sweepWebsites — a request held back at a paused address', () => {
  const PAUSED = 'https://paused.example';
  const DEAD = 'https://dead.example';

  /** A harness where a request to the paused site is held back, as at a paused address: the count moves and the fetch fails; the dead site just fails. */
  const holding = (over: Parameters<typeof harness>[0] = {}) => {
    let held = 0;
    /** One request held back. */
    const hold = (url: string): FetchedPage => {
      held += 1;
      return { ok: false, reason: 'address_paused', attemptedUrl: url };
    };
    const h = harness({
      heldRequests: () => held,
      fetchSite: async (url) => {
        if (url === PAUSED) return hold(url);
        if (url === DEAD) {
          return { ok: false, reason: 'timeout', attemptedUrl: url };
        }
        return live(url);
      },
      ...over,
    });
    return { ...h, hold };
  };

  test('the row is left exactly as it was: nothing written, not a failure, and the rows either side swept as usual', async () => {
    const h = holding({
      rows: [
        row({ companyNumber: '00000001' }),
        row({ companyNumber: '00000002', url: PAUSED }),
        row({ companyNumber: '00000003' }),
      ],
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.leftUnread).toBe(1);
    expect(h.applied.map((a) => a.row.companyNumber)).toEqual([
      '00000001',
      '00000003',
    ]);
    expect(summary).toMatchObject({ live: 2, dead: 0, updated: 2, errored: 0 });
  });

  test('a page held back after the homepage answered leaves the row unjudged too', async () => {
    const h = holding();
    h.deps.fetchPage = async (url) => h.hold(url);
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.leftUnread).toBe(1);
    expect(summary.live).toBe(0);
    expect(h.applied).toEqual([]);
  });

  test('a dry run counts it the same way', async () => {
    const h = holding({ rows: [row({ url: PAUSED }), row()] });
    const summary = await sweepWebsites(config({ dryRun: true }), h.deps);
    expect(summary.leftUnread).toBe(1);
    expect(summary.live).toBe(1);
    expect(h.applied).toEqual([]);
  });

  test('it says nothing about our own egress: it neither counts toward the stop nor clears it', async () => {
    const numbered = (count: number, url: string, from: number) =>
      Array.from({ length: count }, (_, i) =>
        row({ companyNumber: String(from + i).padStart(8, '0'), url }),
      );
    // More held rows than the stop takes, and nothing else: the run goes on.
    const onlyHeld = holding({
      rows: numbered(SYSTEMIC_FAILURE_STREAK + 5, PAUSED, 0),
    });
    const quiet = await sweepWebsites(config({ maxRows: 60 }), onlyHeld.deps);
    expect(quiet.systemicAbort).toBe(false);
    expect(quiet.leftUnread).toBe(SYSTEMIC_FAILURE_STREAK + 5);

    // Held rows in the middle of a run of unreachable ones do not start the count again.
    const broken = holding({
      rows: [
        ...numbered(SYSTEMIC_FAILURE_STREAK - 1, DEAD, 0),
        ...numbered(3, PAUSED, 100),
        ...numbered(5, DEAD, 200),
      ],
    });
    const stopped = await sweepWebsites(config({ maxRows: 60 }), broken.deps);
    expect(stopped.systemicAbort).toBe(true);
    expect(stopped.leftUnread).toBe(3);
    expect(broken.applied).toHaveLength(SYSTEMIC_FAILURE_STREAK);

    // Nor do they add to it: too few unreachable rows stay too few.
    const short = holding({
      rows: [
        ...numbered(SYSTEMIC_FAILURE_STREAK - 5, DEAD, 0),
        ...numbered(10, PAUSED, 100),
        ...numbered(2, DEAD, 200),
      ],
    });
    const ran = await sweepWebsites(config({ maxRows: 60 }), short.deps);
    expect(ran.systemicAbort).toBe(false);
    expect(short.applied).toHaveLength(SYSTEMIC_FAILURE_STREAK - 3);
  });

  test('a homepage that answered still shows our egress works, though its row is left unread', async () => {
    const ANSWERS = 'https://answers.example';
    const numbered = (count: number, url: string, from: number) =>
      Array.from({ length: count }, (_, i) =>
        row({ companyNumber: String(from + i).padStart(8, '0'), url }),
      );
    // One short of the stop, then a homepage that answers with a later page of its row held, then more unreachable rows.
    const h = holding({
      rows: [
        ...numbered(SYSTEMIC_FAILURE_STREAK - 1, DEAD, 0),
        row({ companyNumber: '00000100', url: ANSWERS }),
        ...numbered(SYSTEMIC_FAILURE_STREAK + 5, DEAD, 200),
      ],
    });
    h.deps.fetchPage = async (url) => h.hold(url);
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary.leftUnread).toBe(1);
    expect(summary.live).toBe(0);
    expect(summary.systemicAbort).toBe(false);
    expect(h.applied).toHaveLength(2 * SYSTEMIC_FAILURE_STREAK + 4);
  });

  test('a held row that then fails some other way is still left unread: logged, not an error', async () => {
    const h = holding();
    let asked = 0;
    h.deps.fetchPage = async (url) => {
      asked += 1;
      if (asked === 1) return h.hold(url);
      throw new Error('boom');
    };
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary).toMatchObject({ leftUnread: 1, errored: 0, updated: 0 });
    expect(h.applied).toEqual([]);
    expect(h.logs).toEqual(['  ERROR row 1: boom']);
  });

  test('a homepage that answered shows our egress works even when its row then fails, held request or not', async () => {
    const ANSWERS = 'https://answers.example';
    const numbered = (count: number, url: string, from: number) =>
      Array.from({ length: count }, (_, i) =>
        row({ companyNumber: String(from + i).padStart(8, '0'), url }),
      );
    /** One short of the stop, a row whose homepage answers and whose pages then go wrong, and more unreachable rows. */
    const run = async (
      pages: (url: string, hold: () => FetchedPage) => Promise<FetchedPage>,
    ) => {
      const h = holding({
        rows: [
          ...numbered(SYSTEMIC_FAILURE_STREAK - 1, DEAD, 0),
          row({ companyNumber: '00000100', url: ANSWERS }),
          ...numbered(SYSTEMIC_FAILURE_STREAK + 5, DEAD, 200),
        ],
      });
      h.deps.fetchPage = (url) => pages(url, () => h.hold(url));
      return {
        summary: await sweepWebsites(config({ maxRows: 60 }), h.deps),
        applied: h.applied.length,
      };
    };

    // A page held back, then the next one throwing.
    let asked = 0;
    const held = await run(async (_url, hold) => {
      asked += 1;
      if (asked === 1) return hold();
      throw new Error('boom');
    });
    expect(held.summary).toMatchObject({
      leftUnread: 1,
      errored: 0,
      systemicAbort: false,
    });
    expect(held.applied).toBe(2 * SYSTEMIC_FAILURE_STREAK + 4);

    // Nothing held: the row simply throws after its homepage answered.
    const thrown = await run(async () => {
      throw new Error('boom');
    });
    expect(thrown.summary).toMatchObject({
      leftUnread: 0,
      errored: 1,
      systemicAbort: false,
    });
    expect(thrown.applied).toBe(2 * SYSTEMIC_FAILURE_STREAK + 4);
  });
});

describe('sweepWebsites — dry run parity', () => {
  test('a dry run aborts on broken egress exactly as a real run would', async () => {
    // The abort check sat behind the dry-run `continue`, so --dry-run burned
    // the whole slice's fetches and never reported systemicAbort.
    const rows = Array.from({ length: 60 }, (_, i) =>
      row({ companyNumber: String(i).padStart(8, '0') }),
    );
    const h = harness({
      rows,
      fetchSite: async (url) => ({
        ok: false,
        reason: 'dns_or_refused',
        attemptedUrl: url,
      }),
    });
    const summary = await sweepWebsites(
      config({ maxRows: 60, dryRun: true }),
      h.deps,
    );
    expect(summary.systemicAbort).toBe(true);
    expect(h.applied).toHaveLength(0);
    expect(summary.selected).toBe(60);
    expect(h.logs.some((l) => l.includes('ABORTING'))).toBe(true);
  });
});

describe('sweepWebsites — the breaker does not fire on a working slice', () => {
  test('a run of dead domains after successes does not abort', async () => {
    // Rows are swept in checked_at order and CQC's file is alphabetical by
    // provider, so a defunct group can put many dead domains side by side.
    // Aborting there would skip the rest of a slice that is working fine.
    let n = 0;
    const rows = Array.from({ length: 60 }, (_, i) =>
      row({ companyNumber: String(i).padStart(8, '0') }),
    );
    const h = harness({
      rows,
      hasCompanyNumber: () => true,
      fetchSite: async (url) => {
        n++;
        // First five answer, then a long run of genuinely dead domains.
        return n <= 5
          ? { ok: true, url, html: 'x', attemptedUrl: url }
          : { ok: false, reason: 'dns_or_refused', attemptedUrl: url };
      },
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary.systemicAbort).toBe(false);
    expect(summary.selected).toBe(60);
    expect(summary.updated).toBe(60);
  });

  test('but genuinely broken egress, where nothing succeeds, still aborts', async () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      row({ companyNumber: String(i).padStart(8, '0') }),
    );
    const h = harness({
      rows,
      fetchSite: async (url) => ({
        ok: false,
        reason: 'dns_or_refused',
        attemptedUrl: url,
      }),
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary.systemicAbort).toBe(true);
    expect(summary.updated).toBeLessThanOrEqual(SYSTEMIC_FAILURE_STREAK);
  });
});

describe('sweepWebsites — logging must not leak the dataset', () => {
  test('no company number or url reaches the log when logRows is off', async () => {
    // The repo is public, so Actions logs are world-readable and a per-row line
    // is company_number -> url -> verdict: the enriched dataset itself.
    const rows = Array.from({ length: 60 }, (_, i) =>
      row({
        companyNumber: String(i).padStart(8, '0'),
        url: `https://secret-${i}.example`,
      }),
    );
    const h = harness({ rows, fetchSite: async (url) => live(url, '') });
    await sweepWebsites(config({ maxRows: 60 }), h.deps);
    const printed = h.logs.join('\n');
    for (const r of rows) {
      expect(printed).not.toContain(r.companyNumber);
      expect(printed).not.toContain(r.url);
    }
  });

  test('the heartbeat still reports progress, in aggregate only', async () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      row({ companyNumber: String(i).padStart(8, '0') }),
    );
    const h = harness({ rows, fetchSite: async (url) => live(url, '') });
    await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(h.logs.some((l) => l.includes('50/60 rows'))).toBe(true);
  });

  test('a dry run WITHOUT --verbose is also silent, so CI cannot leak', async () => {
    // The workflow dispatches dry runs too, and those logs are just as public.
    const h = harness();
    await sweepWebsites(config({ dryRun: true }), h.deps);
    expect(h.logs.join('\n')).not.toContain('03260168');
  });

  test('--verbose prints the detail, for a human at a terminal', async () => {
    const h = harness();
    await sweepWebsites(config({ dryRun: true, logRows: true }), h.deps);
    expect(h.logs.join('\n')).toContain('03260168');
  });

  test('a LIVE run never prints rows by default', async () => {
    const h = harness();
    await sweepWebsites(config({ dryRun: false }), h.deps);
    expect(h.logs.join('\n')).not.toContain('03260168');
  });
});

describe('sweepWebsites — the error path must not leak either', () => {
  const throwing = (message: string) =>
    harness({
      rows: [
        row({ companyNumber: '03260168', url: 'https://secret-acme.co.uk' }),
      ],
      fetchSite: async () => {
        throw new Error(message);
      },
    });

  test('a thrown fetch prints no identifiers by default', async () => {
    // This path was unconditional, so one error published a company/URL pair
    // to a public Actions log however logRows was set.
    const h = throwing('boom');
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.errored).toBe(1);
    const printed = h.logs.join('\n');
    expect(printed).not.toContain('03260168');
    expect(printed).not.toContain('secret-acme.co.uk');
    expect(printed).toContain('ERROR row 1');
  });

  test('an error message that quotes the address is redacted too', async () => {
    // DNS and URL-parse errors name what failed, so omitting the prefix alone
    // would still leak through the message.
    const h = throwing('getaddrinfo ENOTFOUND secret-acme.co.uk');
    await sweepWebsites(config(), h.deps);
    const printed = h.logs.join('\n');
    expect(printed).not.toContain('secret-acme.co.uk');
    expect(printed).toContain('<host>');
  });

  test('--verbose still gives a human the full error', async () => {
    const h = throwing('boom');
    await sweepWebsites(config({ logRows: true }), h.deps);
    const printed = h.logs.join('\n');
    expect(printed).toContain('03260168');
    expect(printed).toContain('secret-acme.co.uk');
  });
});

describe('the sweep computes its signals from the right inputs', () => {
  test('judges the host AFTER redirects, not the one we asked for', async () => {
    // The regression this locks: pairing the final page's content with the
    // PRE-redirect host let a row that 301s into a directory escape the
    // deny-list entirely, while the listing itself supplied the confirming
    // signal — publishing a carehome.co.uk page as a company's website.
    const h = harness({
      rows: [row({ url: 'https://www.beachcrofthomes.co.uk' })],
      fetchSite: async () => ({
        ok: true,
        url: 'https://www.carehome.co.uk/carehome.cfm/id/12345',
        attemptedUrl: 'https://www.beachcrofthomes.co.uk',
        html: '<html><body>Beachcroft Homes</body></html>',
      }),
      hasPostcode: () => true,
    });
    await sweepWebsites(config(), h.deps);
    const result = h.applied[0].result as { status: string; evidence: string };
    // Judged as a directory: held back, and NOT promoted off the listing.
    expect(result.status).toBe('candidate');
    expect(result.evidence).toBe('registry');
  });

  test('confirms on the registered postcode found on the homepage', async () => {
    const h = harness({
      rows: [row({ postcode: 'SW1A 1AA' })],
      fetchSite: async (url) => ({
        ok: true,
        url,
        attemptedUrl: url,
        html: '<html><body>Registered office: SW1A 1AA</body></html>',
      }),
      hasPostcode: () => true,
    });
    const summary = await sweepWebsites(config(), h.deps);
    const result = h.applied[0].result as { evidence: string };
    expect(result.evidence).toBe('registry_confirmed');
    expect(summary.corroborated).toBe(1);
  });

  test('counts a withdrawal as demoted, never as promoted', async () => {
    // A mass withdrawal reported under the run's healthiest-looking metric is
    // how a silent unpublish stays invisible.
    //
    // The page has to be SUBSTANTIAL for a withdrawal to happen at all: a
    // cookie wall or a JS shell says nothing about whether the site still
    // publishes the address, and unpublishing off one would make the link
    // flicker. That guard is what the padding here is defeating. And the rest
    // of the site has to have been read: here every other page is not there.
    const realPage = `<html><body><nav><a href="/care">Our care</a></nav>${'Home About us Our care Careers Contact. '.repeat(60)}</body></html>`;
    const h = harness({
      rows: [row({ evidence: 'registry_confirmed', confidence: '0.970' })],
      fetchSite: async (url) => ({
        ok: true,
        url,
        attemptedUrl: url,
        html: realPage,
      }),
      fetchPage: async (url) => ({
        ok: false,
        reason: 'http_error',
        status: 404,
        attemptedUrl: url,
      }),
      hasPostcode: () => false,
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary.demoted).toBe(1);
    expect(summary.promoted).toBe(0);
  });
});

describe("a name_and_place row's re-check", () => {
  const SITE = 'https://www.quillmere.co.uk';
  const PROOF = `${SITE}/privacy`;
  /** Enough text that a page missing the proof says it is missing. */
  const filler = 'Clinical data for practices across the north. '.repeat(40);
  const html = (text: string) =>
    `<html><body><nav><a href="/services">Services</a></nav><p>${text}</p></body></html>`;
  const proved = row({
    companyNumber: '09990117',
    url: SITE,
    evidence: 'name_and_place',
    evidenceUrl: PROOF,
    confidence: '0.900',
    everChecked: true,
    postcode: 'HG1 9ZQ',
    companyName: 'QUILLMERE ANALYTICS LIMITED',
    registerTowns: ['Harrogate'],
    locality: 'Harrogate',
  });
  const NAME = 'This site is run by Quillmere Analytics Ltd.';

  /** A sweep of one row: the homepage and pages given, every other page not there. */
  const sweepOf = async (
    over: Partial<SweepRow>,
    homepage: string,
    pages: Record<string, FetchedPage>,
    deps: Partial<SweepDeps> = {},
  ) => {
    const fetched: string[] = [];
    const h = harness({
      rows: [{ ...proved, ...over }],
      // Officers who are named on none of these pages, unless a test says otherwise.
      officers: async () => [],
      fetchSite: async (url) => live(url, homepage),
      fetchPage: async (url) => {
        fetched.push(url);
        return (
          pages[url] ?? {
            ok: false,
            reason: 'http_error',
            status: 404,
            attemptedUrl: url,
          }
        );
      },
      ...deps,
    });
    const summary = await sweepWebsites(config(), h.deps);
    const result = h.applied[0].result as {
      status: string;
      evidence: string;
      confidence: string;
    };
    return { summary, result, fetched };
  };

  test('the proof still on its page keeps the row published, reading only that page', async () => {
    const { result, fetched } = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: live(PROOF, html(`${NAME} ${filler}`)),
    });
    expect(result).toMatchObject({
      status: 'verified',
      evidence: 'name_and_place',
    });
    expect(fetched).toEqual([PROOF]);
  });

  test('the name gone from every page read holds the row back, the tier kept', async () => {
    const { result, summary, fetched } = await sweepOf(
      {},
      html(`${filler} Harrogate`),
      { [PROOF]: live(PROOF, html(filler)) },
    );
    expect(result).toMatchObject({
      status: 'candidate',
      evidence: 'name_and_place',
      confidence: '0.900',
    });
    expect(summary.nameAndPlaceGone).toBe(1);
    // The proof page, then the walk's nine fixed paths, bar the proof page itself.
    expect(fetched).toHaveLength(9);
  });

  test('the place gone is as good as the name gone', async () => {
    const { result } = await sweepOf({}, html(filler), {
      [PROOF]: live(PROOF, html(`${NAME} ${filler}`)),
    });
    expect(result.status).toBe('candidate');
  });

  test('the proof found again on another page of the walk', async () => {
    const { result } = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: live(PROOF, html(filler)),
      [`${SITE}/terms`]: live(`${SITE}/terms`, html(NAME)),
    });
    expect(result.status).toBe('verified');
  });

  test('a proof page that would not answer is not evidence of absence', async () => {
    const { result, summary } = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: { ok: false, reason: 'timeout', attemptedUrl: PROOF },
    });
    expect(result.status).toBe('verified');
    expect(summary.nameAndPlaceUnread).toBe(1);
  });

  test('nor is a thin proof page, a thin homepage, or a walked page that refused us', async () => {
    const thinProof = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: live(PROOF, html('Accept cookies')),
    });
    expect(thinProof.result.status).toBe('verified');
    const thinHome = await sweepOf({}, html('Harrogate'), {
      [PROOF]: live(PROOF, html(filler)),
    });
    expect(thinHome.result.status).toBe('verified');
    const refused = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: live(PROOF, html(filler)),
      [`${SITE}/terms`]: {
        ok: false,
        reason: 'http_error',
        status: 403,
        attemptedUrl: `${SITE}/terms`,
      },
    });
    expect(refused.result.status).toBe('verified');
  });

  test('a proof page robots.txt now closes is unread; a walked file is not there', async () => {
    const closed = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: { ok: false, reason: 'blocked_by_robots', attemptedUrl: PROOF },
    });
    expect(closed.result.status).toBe('verified');
    const file = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: live(PROOF, html(filler)),
      [`${SITE}/terms`]: {
        ok: false,
        reason: 'not_html',
        attemptedUrl: `${SITE}/terms`,
      },
    });
    expect(file.result.status).toBe('candidate');
  });

  describe('a homepage that shows a plain fetch nothing', () => {
    const shell = '<html><body><div id="root"></div></body></html>';
    const notThere = (url: string): FetchedPage => ({
      ok: false,
      reason: 'http_error',
      status: 404,
      attemptedUrl: url,
    });

    test('is read in a browser, as discovery read it, and so is its walk', async () => {
      const rendered: string[] = [];
      const { result, summary, fetched } = await sweepOf(
        {},
        shell,
        {},
        {
          renderPage: async (url) => {
            rendered.push(url);
            if (url === SITE)
              return live(`${SITE}/`, html(`${filler} Harrogate`));
            if (url === PROOF) return live(PROOF, html(`${NAME} ${filler}`));
            return notThere(url);
          },
        },
      );
      expect(result).toMatchObject({
        status: 'verified',
        evidence: 'name_and_place',
      });
      expect(summary.nameAndPlaceRendered).toBe(1);
      expect(rendered).toEqual([SITE, PROOF]);
      expect(fetched).toEqual([]);
    });

    test('restores a held row once the browser reads the proof', async () => {
      const { result } = await sweepOf(
        { status: 'candidate' },
        shell,
        {},
        {
          renderPage: async (url) =>
            url === SITE
              ? live(`${SITE}/`, html(`${NAME} ${filler} Harrogate`))
              : notThere(url),
        },
      );
      expect(result.status).toBe('verified');
    });

    test('a render that fails reads nothing: the row stays as it was', async () => {
      for (const status of ['candidate', 'verified'] as const) {
        const { result, summary } = await sweepOf(
          { status },
          shell,
          {},
          {
            renderPage: async () => ({
              ok: false,
              reason: 'timeout',
              attemptedUrl: SITE,
            }),
          },
        );
        expect(result.status).toBe(status);
        expect(summary).toMatchObject({
          nameAndPlaceRendered: 1,
          nameAndPlaceUnread: 1,
          noSiteThere: 0,
        });
      }
    });

    test('a render that lands on a directory holds a published row back, and nothing on the listing is read', async () => {
      // The listing prints the name, the place and the number: none of it is the site naming itself.
      const listing = html(
        `${NAME} ${filler} Harrogate. Company number 09990117.`,
      );
      const rendered: string[] = [];
      const { result, summary, fetched } = await sweepOf(
        {},
        shell,
        // Still on its proof page, which a held row has no use for.
        { [PROOF]: live(PROOF, html(`${NAME} ${filler}`)) },
        {
          renderPage: async (url) => {
            rendered.push(url);
            return {
              ok: true,
              url: 'https://www.yell.com/biz/quillmere',
              attemptedUrl: url,
              html: listing,
            };
          },
        },
      );
      expect(result).toMatchObject({
        status: 'candidate',
        evidence: 'name_and_place',
        confidence: '0.900',
      });
      expect(summary).toMatchObject({
        nameAndPlaceRendered: 1,
        noSiteThere: 1,
        nameAndPlaceUnread: 0,
        nameAndPlaceGone: 0,
        promoted: 0,
      });
      expect(rendered).toEqual([SITE]);
      expect(fetched).toEqual([]);
    });

    test('a render that lands on a parked page holds it back too', async () => {
      const { result, summary, fetched } = await sweepOf(
        {},
        shell,
        { [PROOF]: live(PROOF, html(`${NAME} ${filler}`)) },
        {
          renderPage: async (url) =>
            live(url, '<html><body>This domain is for sale.</body></html>'),
        },
      );
      expect(result).toMatchObject({
        status: 'candidate',
        evidence: 'name_and_place',
      });
      expect(summary).toMatchObject({
        noSiteThere: 1,
        nameAndPlaceUnread: 0,
        nameAndPlaceGone: 0,
      });
      expect(fetched).toEqual([]);
    });

    test("a render that lands on a platform's page reads nothing and holds nothing, as a fetch landing there holds nothing", async () => {
      const { result, summary } = await sweepOf(
        {},
        shell,
        {},
        {
          renderPage: async (url) => ({
            ok: true,
            url: 'https://quillmere.wixsite.com/home',
            attemptedUrl: url,
            html: html(`${NAME} ${filler} Harrogate`),
          }),
        },
      );
      expect(result.status).toBe('verified');
      expect(summary).toMatchObject({
        nameAndPlaceRendered: 1,
        nameAndPlaceUnread: 1,
        noSiteThere: 0,
      });
    });

    test('a site too slow for its visit is unread, never gone', async () => {
      const rendered: string[] = [];
      try {
        const { result, summary } = await sweepOf(
          {},
          shell,
          {},
          {
            renderPage: async (url) => {
              rendered.push(url);
              // Every page takes most of the visit.
              setSystemTime(new Date(Date.now() + 60_000));
              return url === SITE
                ? live(`${SITE}/`, html(`${filler} Harrogate`))
                : notThere(url);
            },
          },
        );
        expect(rendered).toEqual([SITE, PROOF]);
        expect(result.status).toBe('verified');
        expect(summary).toMatchObject({
          nameAndPlaceGone: 0,
          nameAndPlaceUnread: 1,
        });
      } finally {
        setSystemTime();
      }
    });

    test('a homepage that reads normally is never rendered', async () => {
      const { summary } = await sweepOf(
        {},
        html(`${filler} Harrogate`),
        { [PROOF]: live(PROOF, html(`${NAME} ${filler}`)) },
        {
          renderPage: async () => {
            throw new Error('rendered');
          },
        },
      );
      expect(summary).toMatchObject({ nameAndPlaceRendered: 0, errored: 0 });
    });
  });

  test('a homepage whose menu its scripts build is unread: a proof read in a browser is never withdrawn by a raw read', async () => {
    const { result, summary } = await sweepOf(
      {},
      `<html><body><p>${filler} Harrogate</p></body></html>`,
      { [PROOF]: live(PROOF, html(filler)) },
    );
    expect(result.status).toBe('verified');
    expect(summary.nameAndPlaceUnread).toBe(1);
  });

  test('a row held back stays held while its proof cannot be read, and returns when it can', async () => {
    const unread = await sweepOf(
      { status: 'candidate' },
      html(`${filler} Harrogate`),
      {
        [PROOF]: { ok: false, reason: 'timeout', attemptedUrl: PROOF },
      },
    );
    expect(unread.result.status).toBe('candidate');
    const read = await sweepOf(
      { status: 'candidate' },
      html(`${filler} Harrogate`),
      {
        [PROOF]: live(PROOF, html(`${NAME} ${filler}`)),
      },
    );
    expect(read.result.status).toBe('verified');
  });

  test('the officer arm re-reads the officers, resigned ones included', async () => {
    const team = 'https://www.quillmere.co.uk/team';
    const asked: string[] = [];
    const { result } = await sweepOf(
      { url: 'https://www.quillmere.co.uk', evidenceUrl: team },
      html(`${filler} Harrogate`),
      { [team]: live(team, html(`Idris Tallowmere, founder. ${filler}`)) },
      {
        officers: async (companyNumber) => {
          asked.push(companyNumber);
          return [{ forename: 'IDRIS', surname: 'TALLOWMERE', current: false }];
        },
      },
    );
    expect(result.status).toBe('verified');
    expect(asked).toEqual(['09990117']);
  });

  test('asks for officers only once the proof page has been read', async () => {
    const Q = 'https://www.quillmere.co.uk';
    const asked: string[] = [];
    const { result, fetched } = await sweepOf(
      { url: Q, evidenceUrl: `${Q}/privacy` },
      html(`${filler} Harrogate`),
      { [`${Q}/privacy`]: live(`${Q}/privacy`, html(`${NAME} ${filler}`)) },
      {
        officers: async (companyNumber) => {
          asked.push(companyNumber);
          return [];
        },
      },
    );
    expect(result.status).toBe('verified');
    expect(fetched).toEqual([`${Q}/privacy`]);
    expect(asked).toEqual([]);
  });

  test('a bot challenge, on the homepage, the proof page or a walked page, leaves it unread', async () => {
    const challenge = html(
      `Just a moment... Checking your browser before accessing. ${filler}`,
    );
    const home = await sweepOf({}, challenge, {
      [PROOF]: live(PROOF, html(filler)),
    });
    expect(home.result.status).toBe('verified');
    const proof = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: live(PROOF, challenge),
    });
    expect(proof.result.status).toBe('verified');
    const walked = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: live(PROOF, html(filler)),
      [`${SITE}/terms`]: live(`${SITE}/terms`, challenge),
    });
    expect(walked.result.status).toBe('verified');
  });

  test('a proof that moved is read where it is now, and that page is kept', async () => {
    const terms = `${SITE}/terms`;
    const { result } = await sweepOf({}, html(`${filler} Harrogate`), {
      [terms]: live(terms, html(`${NAME} ${filler}`)),
    });
    expect(result).toMatchObject({ status: 'verified', evidenceUrl: terms });
  });

  test('a held row a failed fetch interrupted stays held until its proof is read', async () => {
    const { result } = await sweepOf(
      { status: 'unreachable' },
      html(`${filler} Harrogate`),
      { [PROOF]: { ok: false, reason: 'timeout', attemptedUrl: PROOF } },
    );
    expect(result.status).toBe('candidate');
  });

  test('with the proof page gone, the officers still decide it once every page is read', async () => {
    const Q = 'https://www.quillmere.co.uk';
    const { result } = await sweepOf(
      { url: Q, evidenceUrl: `${Q}/team`, status: 'candidate' },
      html(`${filler} Harrogate. Idris Tallowmere, director.`),
      {},
      {
        officers: async () => [
          { forename: 'IDRIS', surname: 'TALLOWMERE', current: true },
        ],
      },
    );
    expect(result.status).toBe('verified');
  });

  test('without the officer lookup the officer arm is unread, never gone', async () => {
    const { result, summary } = await sweepOf(
      {
        url: 'https://www.quillmere.co.uk',
        evidenceUrl: 'https://www.quillmere.co.uk/team',
      },
      html(`${filler} Harrogate`),
      {},
      { officers: undefined },
    );
    expect(result.status).toBe('verified');
    expect(summary.nameAndPlaceUnread).toBe(1);
  });

  test('its number on the site promotes it, with no re-check', async () => {
    const { result, fetched } = await sweepOf(
      {},
      html(`${filler} Company No. 09990117`),
      {},
      { hasCompanyNumber: (page) => page.includes('09990117') },
    );
    expect(result.evidence).toBe('crn_on_page');
    expect(fetched).toEqual([]);
  });

  test('its number on a page the re-check reads promotes it too', async () => {
    // The name left the proof page, which now states the number instead.
    const { result, summary, fetched } = await sweepOf(
      {},
      html(`${filler} Harrogate`),
      {
        [PROOF]: live(PROOF, html(`Company number 09990117. ${filler}`)),
      },
    );
    expect(result).toMatchObject({
      status: 'verified',
      evidence: 'crn_on_page',
      confidence: '0.990',
    });
    expect(summary).toMatchObject({ promoted: 1, nameAndPlaceGone: 0 });
    expect(fetched).toEqual([PROOF]);
  });

  test('a fetch that lands on a directory or a parked page holds the row, with no re-check', async () => {
    const proof = { [PROOF]: live(PROOF, html(`${NAME} ${filler}`)) };
    const listed = await sweepOf({}, '', proof, {
      fetchSite: async (url) => ({
        ok: true,
        url: 'https://www.yell.com/biz/quillmere',
        attemptedUrl: url,
        html: html(`${NAME} ${filler} Harrogate`),
      }),
    });
    const parked = await sweepOf(
      {},
      '<html><body>This domain is for sale.</body></html>',
      proof,
    );
    for (const { result, summary, fetched } of [listed, parked]) {
      expect(result).toMatchObject({
        status: 'candidate',
        evidence: 'name_and_place',
      });
      expect(summary).toMatchObject({ noSiteThere: 1, nameAndPlaceUnread: 0 });
      expect(fetched).toEqual([]);
    }
  });

  test('its walk stays on the stored host, whichever host serves the homepage', async () => {
    const fetched: string[] = [];
    const h = harness({
      rows: [proved],
      officers: async () => [],
      fetchSite: async (url) => ({
        ok: true,
        url: 'https://www.quillmere-group.co.uk/',
        attemptedUrl: url,
        html: html(`${filler} Harrogate`),
      }),
      fetchPage: async (url) => {
        fetched.push(url);
        return {
          ok: false,
          reason: 'http_error',
          status: 404,
          attemptedUrl: url,
        };
      },
    });
    await sweepWebsites(config(), h.deps);
    // The proof page, then the nine fixed paths, bar the proof page itself.
    expect(fetched).toHaveLength(9);
    expect(fetched.every((url) => url.startsWith(SITE))).toBe(true);
  });

  test('other tiers are never re-checked', async () => {
    const { fetched } = await sweepOf(
      { evidence: 'postcode_on_page', confidence: '0.850' },
      html(filler),
      {},
    );
    expect(fetched).toEqual([]);
  });
});

describe("a registry row's confirmation, re-read when the homepage shows no postcode", () => {
  const SITE = 'https://www.quillmere.co.uk';
  const PROOF = `${SITE}/contact`;
  const filler = 'Home care across the north of England. '.repeat(40);
  const html = (text: string) =>
    `<html><body><nav><a href="/services">Services</a></nav><p>${text}</p></body></html>`;
  const confirmed = row({
    companyNumber: '09990117',
    url: SITE,
    evidence: 'registry_confirmed',
    evidenceUrl: PROOF,
    confidence: '0.970',
    everChecked: true,
    postcode: 'HG1 9ZQ',
    companyName: 'QUILLMERE CARE LIMITED',
    registerTowns: ['Harrogate'],
    locality: 'Harrogate',
  });
  const ADDRESS = 'Quillmere Care, 4 Station Parade, HG1 9ZQ.';
  const NAME = 'This site is run by Quillmere Care Ltd.';

  /** A sweep of one row: the homepage and pages given, every other page not there. */
  const sweepOf = async (
    over: Partial<SweepRow>,
    homepage: string,
    pages: Record<string, FetchedPage>,
    deps: Partial<SweepDeps> = {},
  ) => {
    const fetched: string[] = [];
    const h = harness({
      rows: [{ ...confirmed, ...over }],
      officers: async () => [],
      fetchSite: async (url) => live(url, homepage),
      fetchPage: async (url) => {
        fetched.push(url);
        return (
          pages[url] ?? {
            ok: false,
            reason: 'http_error',
            status: 404,
            attemptedUrl: url,
          }
        );
      },
      ...deps,
    });
    const summary = await sweepWebsites(config(), h.deps);
    const result = h.applied[0].result as {
      status: string;
      evidence: string;
      confidence: string;
      evidenceUrl: string | null;
    };
    return { summary, result, fetched };
  };

  test('the postcode still on its page, which names the company: confirmed, reading only that page', async () => {
    const { result, fetched, summary } = await sweepOf({}, html(filler), {
      [PROOF]: live(PROOF, html(`${ADDRESS} ${filler}`)),
    });
    expect(result).toMatchObject({
      status: 'verified',
      evidence: 'registry_confirmed',
      confidence: '0.970',
      evidenceUrl: PROOF,
    });
    expect(fetched).toEqual([PROOF]);
    expect(summary).toMatchObject({ demoted: 0, confirmationGone: 0 });
  });

  test('the postcode on a page that names another business confirms nothing', async () => {
    // A neighbour at the same address: the postcode alone is an address, not the company.
    const { result } = await sweepOf(
      { url: 'https://www.northgate-homes.co.uk', evidenceUrl: null },
      html(filler),
      {
        'https://www.northgate-homes.co.uk/contact': live(
          'https://www.northgate-homes.co.uk/contact',
          html(`Northgate Homes, 4 Station Parade, HG1 9ZQ. ${filler}`),
        ),
      },
    );
    expect(result.evidence).toBe('registry');
  });

  describe("a register entry listing another body's site at the registered address", () => {
    // A care company a council owns, registered at the council's offices.
    const COUNCIL = 'https://www.dunmarrow.gov.uk';
    const CONTACT = `${COUNCIL}/contact-us`;
    const owned: Partial<SweepRow> = {
      companyNumber: '09990119',
      url: COUNCIL,
      evidenceUrl: CONTACT,
      postcode: 'DM1 4QH',
      companyName: 'DUNMARROW CARELINE LIMITED',
      sponsorNames: ['Dunmarrow Careline Limited'],
      registerTowns: ['Dunmarrow'],
      locality: 'Dunmarrow',
    };
    const OFFICES =
      "Dunmarrow County Council's main office is County Hall, Market Road, Dunmarrow DM1 4QH.";

    test("the council's address on its own contact page confirms nothing for a care company it owns: withdrawn", async () => {
      // Named by the host for one, and for the other by the one word the council's own name has.
      for (const companyName of [
        'DUNMARROW CARELINE LIMITED',
        'DUNMARROW CARE LIMITED',
      ]) {
        const { result, summary } = await sweepOf(
          { ...owned, companyName, sponsorNames: [] },
          html(filler),
          { [CONTACT]: live(CONTACT, html(`${OFFICES} ${filler}`)) },
        );
        expect(result).toMatchObject({
          status: 'verified',
          evidence: 'registry',
          confidence: '0.950',
        });
        expect(summary).toMatchObject({ confirmationGone: 1, demoted: 1 });
      }
    });

    test('the same address beside the company named in the text keeps it confirmed', async () => {
      const { result, fetched } = await sweepOf(owned, html(filler), {
        [CONTACT]: live(
          CONTACT,
          html(`${OFFICES} Dunmarrow Careline is based here too. ${filler}`),
        ),
      });
      expect(result).toMatchObject({
        evidence: 'registry_confirmed',
        evidenceUrl: CONTACT,
      });
      expect(fetched).toEqual([CONTACT]);
    });

    test("a medical centre's homepage, read in a browser, confirms nothing for a dental company at its address: withdrawn", async () => {
      const CENTRE = 'https://www.harrowfen.co.uk';
      const { result, summary } = await sweepOf(
        {
          companyNumber: '09990118',
          url: CENTRE,
          evidenceUrl: null,
          postcode: 'HF2 3HP',
          companyName: 'HARROWFEN DENTAL STUDIO LIMITED',
          sponsorNames: [],
          registerTowns: [],
          locality: 'Harrowfen',
        },
        '<html><body><div id="app"></div></body></html>',
        {},
        {
          renderPage: async (url) =>
            url === CENTRE
              ? live(
                  url,
                  html(
                    `Harrowfen Medical Centre - 6 Harrowfen Road, HF2 3HP. ${filler}`,
                  ),
                )
              : {
                  ok: false,
                  reason: 'http_error',
                  status: 404,
                  attemptedUrl: url,
                },
        },
      );
      expect(result).toMatchObject({
        status: 'verified',
        evidence: 'registry',
      });
      expect(summary).toMatchObject({
        confirmationRendered: 1,
        confirmationGone: 1,
        demoted: 1,
      });
    });
  });

  test('the two-signal rule still read on the site keeps it confirmed', async () => {
    const { result } = await sweepOf({}, html(`${filler} Harrogate`), {
      [PROOF]: live(PROOF, html(`${NAME} ${filler}`)),
    });
    expect(result).toMatchObject({
      status: 'verified',
      evidence: 'registry_confirmed',
      evidenceUrl: PROOF,
    });
  });

  test('the rule is read on the host that served the homepage, as the re-walk read it', async () => {
    // Stored under an old domain that names nobody; it serves the company's own.
    const old = 'https://www.oldbrand.co.uk';
    const served = async (homepage: string, servedUrl: string) => {
      const h = harness({
        rows: [{ ...confirmed, url: old, evidenceUrl: null }],
        officers: async () => [],
        fetchSite: async (url) => ({
          ok: true,
          url: servedUrl,
          attemptedUrl: url,
          html: homepage,
        }),
        fetchPage: async (url) => ({
          ok: false,
          reason: 'http_error',
          status: 404,
          attemptedUrl: url,
        }),
      });
      await sweepWebsites(config(), h.deps);
      return (h.applied[0].result as { evidence: string }).evidence;
    };
    const page = html(`${NAME} ${filler} Harrogate`);
    expect(await served(page, `${SITE}/`)).toBe('registry_confirmed');
    expect(await served(page, 'https://www.northgate-homes.co.uk/')).toBe(
      'registry',
    );
  });

  test('gone from every page read: withdrawn, and counted as a demotion', async () => {
    const { result, summary, fetched } = await sweepOf({}, html(filler), {
      [PROOF]: live(PROOF, html(filler)),
    });
    expect(result).toMatchObject({
      status: 'verified',
      evidence: 'registry',
      confidence: '0.950',
    });
    expect(summary).toMatchObject({ confirmationGone: 1, demoted: 1 });
    // The proof page, then the walk's nine fixed paths, bar the proof page itself.
    expect(fetched).toHaveLength(9);
  });

  test('a page that would not answer is not evidence of absence', async () => {
    const { result, summary } = await sweepOf({}, html(filler), {
      [PROOF]: { ok: false, reason: 'timeout', attemptedUrl: PROOF },
    });
    expect(result.evidence).toBe('registry_confirmed');
    expect(summary).toMatchObject({ confirmationUnread: 1, demoted: 0 });
  });

  test('a homepage the postcode check confirms is confirmed there, and nothing else is read', async () => {
    const { result, fetched } = await sweepOf(
      {},
      html(filler),
      {},
      {
        hasPostcode: () => true,
      },
    );
    expect(result.evidence).toBe('registry_confirmed');
    expect(fetched).toEqual([]);
  });

  test('a registry row no page has confirmed is not re-read: the re-walk does that', async () => {
    const { result, fetched } = await sweepOf(
      { evidence: 'registry', confidence: '0.950' },
      html(`${NAME} ${filler} Harrogate`),
      { [PROOF]: live(PROOF, html(`${ADDRESS} ${filler}`)) },
    );
    expect(result.evidence).toBe('registry');
    expect(fetched).toEqual([]);
  });

  test('a number found this pass outranks it and skips the re-read', async () => {
    const { result, fetched } = await sweepOf(
      {},
      html(filler),
      {},
      {
        hasCompanyNumber: () => true,
      },
    );
    expect(result.evidence).toBe('crn_on_page');
    expect(fetched).toEqual([]);
  });

  test('a fetch that lands on a directory or a parked page holds the row, with no re-read', async () => {
    const proof = { [PROOF]: live(PROOF, html(`${ADDRESS} ${filler}`)) };
    const listed = await sweepOf({}, '', proof, {
      fetchSite: async (url) => ({
        ok: true,
        url: 'https://www.yell.com/biz/quillmere-care',
        attemptedUrl: url,
        html: html(filler),
      }),
    });
    // A directory withdraws the rung; a parked page says nothing about it.
    expect(listed.result).toMatchObject({
      status: 'candidate',
      evidence: 'registry',
    });
    const parked = await sweepOf(
      {},
      '<html><body>Website coming soon.</body></html>',
      proof,
    );
    expect(parked.result).toMatchObject({
      status: 'candidate',
      evidence: 'registry_confirmed',
    });
    for (const { summary, fetched } of [listed, parked]) {
      expect(summary).toMatchObject({ noSiteThere: 1, confirmationUnread: 0 });
      expect(fetched).toEqual([]);
    }
  });

  test('a homepage a plain fetch shows nothing of is read in a browser, counted apart', async () => {
    const shell = '<html><body><div id="app"></div></body></html>';
    const { result, summary } = await sweepOf(
      {},
      shell,
      {},
      {
        // The rendered homepage carries it; no other page is there.
        renderPage: async (url) =>
          url === SITE
            ? live(url, html(`${ADDRESS} ${filler}`))
            : {
                ok: false,
                reason: 'http_error',
                status: 404,
                attemptedUrl: url,
              },
      },
    );
    // Read as holding on the rendered homepage, not merely kept because the plain one was thin.
    expect(result).toMatchObject({
      evidence: 'registry_confirmed',
      evidenceUrl: SITE,
    });
    expect(summary).toMatchObject({
      confirmationRendered: 1,
      nameAndPlaceRendered: 0,
      confirmationGone: 0,
    });
  });

  describe('a homepage only a browser can read', () => {
    const shell = '<html><body><div id="app"></div></body></html>';
    const notThere = (url: string): FetchedPage => ({
      ok: false,
      reason: 'http_error',
      status: 404,
      attemptedUrl: url,
    });

    test('read there as showing nothing, with every other page gone: withdrawn', async () => {
      // The plain fetch is too thin to say; the browser read the site, and it is not there.
      const { result, summary } = await sweepOf(
        {},
        shell,
        {},
        {
          renderPage: async (url) =>
            url === SITE ? live(url, html(filler)) : notThere(url),
        },
      );
      expect(result).toMatchObject({
        evidence: 'registry',
        confidence: '0.950',
      });
      expect(summary).toMatchObject({
        confirmationRendered: 1,
        confirmationGone: 1,
        confirmationUnread: 0,
        demoted: 1,
      });
    });

    test('a browser that cannot read it either withdraws nothing', async () => {
      const { result, summary } = await sweepOf(
        {},
        shell,
        {},
        {
          renderPage: async (url) => ({
            ok: false,
            reason: 'timeout',
            attemptedUrl: url,
          }),
        },
      );
      expect(result.evidence).toBe('registry_confirmed');
      expect(summary).toMatchObject({
        confirmationGone: 0,
        confirmationUnread: 1,
        demoted: 0,
      });
    });

    test('its number shown there promotes the row, on the address the row stores', async () => {
      const { result, summary } = await sweepOf(
        {},
        shell,
        {},
        {
          renderPage: async (url) =>
            url === SITE
              ? {
                  ok: true,
                  // The browser landed on the site's own welcome page.
                  url: `${SITE}/welcome`,
                  attemptedUrl: url,
                  html: html(`Company number 09990117. ${filler}`),
                }
              : notThere(url),
        },
      );
      expect(result).toMatchObject({
        status: 'verified',
        evidence: 'crn_on_page',
        confidence: '0.990',
        evidenceUrl: SITE,
      });
      expect(summary).toMatchObject({ promoted: 1, confirmationGone: 0 });
    });

    test('landing on a directory there: the confirmation is withdrawn and the row held, nothing on the listing read', async () => {
      // The listing prints the address and the number: a register's page about the company.
      const listing = html(
        `${ADDRESS} Registered in England, company number 09990117. ${filler}`,
      );
      const rendered: string[] = [];
      const { result, summary, fetched } = await sweepOf(
        {},
        shell,
        // Still on its proof page, which a held row has no use for.
        { [PROOF]: live(PROOF, html(`${ADDRESS} ${filler}`)) },
        {
          renderPage: async (url) => {
            rendered.push(url);
            return {
              ok: true,
              url: 'https://www.yell.com/biz/quillmere-care',
              attemptedUrl: url,
              html: listing,
            };
          },
        },
      );
      expect(result).toMatchObject({
        status: 'candidate',
        evidence: 'registry',
        confidence: '0.950',
      });
      expect(summary).toMatchObject({
        confirmationRendered: 1,
        noSiteThere: 1,
        demoted: 1,
        promoted: 0,
        confirmationUnread: 0,
        confirmationGone: 0,
      });
      expect(rendered).toEqual([SITE]);
      expect(fetched).toEqual([]);
    });

    test('landing on a parked page there: held, and nothing withdrawn on a page that says nothing', async () => {
      // No links but plenty of text: without the browser's read, a homepage that would withdraw the rung.
      const wordy = `<html><body><p>${filler}</p></body></html>`;
      for (const homepage of [shell, wordy]) {
        const { result, summary, fetched } = await sweepOf(
          {},
          homepage,
          { [PROOF]: live(PROOF, html(`${ADDRESS} ${filler}`)) },
          {
            renderPage: async (url) =>
              live(url, '<html><body>Website coming soon.</body></html>'),
          },
        );
        expect(result).toMatchObject({
          status: 'candidate',
          evidence: 'registry_confirmed',
          confidence: '0.970',
        });
        expect(summary).toMatchObject({
          noSiteThere: 1,
          demoted: 0,
          confirmationUnread: 0,
          confirmationGone: 0,
        });
        expect(fetched).toEqual([]);
      }
    });
  });

  describe("the company's own number on a page the re-read reaches", () => {
    const NUMBER = 'Registered in England, company number 09990117.';

    test('outranks a confirmation that still holds there', async () => {
      const { result, summary } = await sweepOf({}, html(filler), {
        [PROOF]: live(PROOF, html(`${ADDRESS} ${NUMBER} ${filler}`)),
      });
      expect(result).toMatchObject({
        status: 'verified',
        evidence: 'crn_on_page',
        confidence: '0.990',
        evidenceUrl: PROOF,
      });
      expect(summary).toMatchObject({ promoted: 1, demoted: 0 });
    });

    test('keeps a row whose confirmation is gone from being withdrawn', async () => {
      // The address left the site; a later page of the walk states the number.
      const terms = `${SITE}/terms`;
      const { result, summary } = await sweepOf({}, html(filler), {
        [PROOF]: live(PROOF, html(filler)),
        [terms]: live(terms, html(`${NUMBER} ${filler}`)),
      });
      expect(result).toMatchObject({
        status: 'verified',
        evidence: 'crn_on_page',
        evidenceUrl: terms,
      });
      expect(summary).toMatchObject({
        promoted: 1,
        demoted: 0,
        confirmationGone: 0,
        confirmationUnread: 0,
      });
    });

    test('a path that lands on a directory states nothing', async () => {
      // A register's page about the company carries its number; it is not the site naming itself.
      const listing =
        'https://find-and-update.company-information.service.gov.uk/company/09990117';
      const { result } = await sweepOf(
        {},
        html(filler),
        {
          [PROOF]: {
            ok: true,
            url: listing,
            attemptedUrl: PROOF,
            html: html(`${NUMBER} ${filler}`),
          },
        },
        // The shipped check, which reads the number on that page.
        { hasCompanyNumber: pageShowsCompanyNumber },
      );
      expect(result.evidence).toBe('registry');
    });
  });

  describe('a stored address that another host serves', () => {
    const OLD = 'https://www.oldbrand.co.uk';
    /** The stored host forwards its homepage to the company's own site; `pages` answer, the rest are not there. */
    const forwarded = async (pages: Record<string, FetchedPage>) => {
      const fetched: string[] = [];
      const h = harness({
        rows: [{ ...confirmed, url: OLD, evidenceUrl: null }],
        officers: async () => [],
        fetchSite: async (url) => ({
          ok: true,
          url: `${SITE}/`,
          attemptedUrl: url,
          html: html(filler),
        }),
        fetchPage: async (url) => {
          fetched.push(url);
          return (
            pages[url] ?? {
              ok: false,
              reason: 'http_error',
              status: 404,
              attemptedUrl: url,
            }
          );
        },
      });
      const summary = await sweepWebsites(config(), h.deps);
      const result = h.applied[0].result as {
        evidence: string;
        evidenceUrl: string | null;
      };
      return { summary, result, fetched };
    };

    test("is read on that host's own pages before anything is withdrawn", async () => {
      // The stored host answers none of its own paths; the address is on the served site's contact page.
      const { result, summary, fetched } = await forwarded({
        [PROOF]: live(PROOF, html(`${ADDRESS} ${filler}`)),
      });
      expect(result).toMatchObject({
        evidence: 'registry_confirmed',
        evidenceUrl: PROOF,
      });
      expect(summary).toMatchObject({ confirmationGone: 0, demoted: 0 });
      expect(fetched.every((url) => url.startsWith(SITE))).toBe(true);
    });

    test("and on the stored host's paths too, which may map them elsewhere", async () => {
      const moved = `${SITE}/get-in-touch`;
      const { result } = await forwarded({
        [`${OLD}/contact`]: {
          ok: true,
          url: moved,
          attemptedUrl: `${OLD}/contact`,
          html: html(`${ADDRESS} ${filler}`),
        },
      });
      expect(result).toMatchObject({
        evidence: 'registry_confirmed',
        evidenceUrl: moved,
      });
    });

    test('gone from both hosts: withdrawn, each fixed path asked for on each', async () => {
      const { result, summary, fetched } = await forwarded({});
      expect(result.evidence).toBe('registry');
      expect(summary).toMatchObject({ confirmationGone: 1, demoted: 1 });
      expect(fetched).toHaveLength(18);
      expect(fetched.slice(0, 9).every((url) => url.startsWith(SITE))).toBe(
        true,
      );
      expect(fetched.slice(9).every((url) => url.startsWith(OLD))).toBe(true);
    });

    test('a host that differs only by www is one site, read once', async () => {
      const fetched: string[] = [];
      const h = harness({
        rows: [
          {
            ...confirmed,
            url: 'https://quillmere.co.uk',
            evidenceUrl: null,
          },
        ],
        officers: async () => [],
        fetchSite: async (url) => ({
          ok: true,
          url: `${SITE}/`,
          attemptedUrl: url,
          html: html(filler),
        }),
        fetchPage: async (url) => {
          fetched.push(url);
          return {
            ok: false,
            reason: 'http_error',
            status: 404,
            attemptedUrl: url,
          };
        },
      });
      await sweepWebsites(config(), h.deps);
      expect(fetched).toHaveLength(9);
    });
  });
});

describe('sweepWebsites — assessed rows', () => {
  const holding =
    '<html><body><h1>Harrowby Joinery Ltd</h1><p>We have ceased trading. Thank you to all our customers.</p></body></html>';

  test('a holding page holds an assessed row back and counts it', async () => {
    const h = harness({
      rows: [row({ evidence: 'assessed', confidence: '0.750' })],
      fetchSite: async (url) => live(url, holding),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({
      status: 'candidate',
      evidence: 'assessed',
    });
    expect(summary.noSiteThere).toBe(1);
  });

  test('the same page holds no other tier', async () => {
    const h = harness({
      rows: [row({ evidence: 'postcode_on_page', confidence: '0.850' })],
      fetchSite: async (url) => live(url, holding),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({ status: 'verified' });
    expect(summary.noSiteThere).toBe(0);
  });
});

describe('sweepWebsites — an assessed row served from another host', () => {
  const page =
    '<html><body><nav>Home About Services Contact</nav><p>Fabrication since 1987.</p></body></html>';
  const assessedRow = row({
    evidence: 'assessed',
    confidence: '0.750',
    url: 'https://www.acmewidgets.co.uk',
  });

  test('is held while the host that served its page names no company of the row', async () => {
    const h = harness({
      rows: [assessedRow],
      fetchSite: async (url) => ({
        ok: true,
        url: 'https://www.elsewhere-trading.co.uk/',
        html: page,
        attemptedUrl: url,
      }),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({
      status: 'candidate',
      evidence: 'assessed',
    });
    expect(summary.noSiteThere).toBe(1);
  });

  test('renders while its own host serves it', async () => {
    const h = harness({
      rows: [assessedRow],
      fetchSite: async (url) => live(url, page),
    });
    await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({ status: 'verified' });
  });

  test('another tier redirecting the same way is not held by it', async () => {
    const h = harness({
      rows: [row({ evidence: 'postcode_on_page', confidence: '0.850' })],
      fetchSite: async (url) => ({
        ok: true,
        url: 'https://www.elsewhere-trading.co.uk/',
        html: page,
        attemptedUrl: url,
      }),
    });
    await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({ status: 'verified' });
  });
});

describe('sweepWebsites — reviewed rows', () => {
  const holding =
    '<html><body><h1>Harrowby Joinery Ltd</h1><p>We have ceased trading. Thank you to all our customers.</p></body></html>';
  const page =
    '<html><body><nav>Home About Services Contact</nav><p>Fabrication since 1987.</p></body></html>';
  const reviewedRow = row({
    evidence: 'reviewed',
    confidence: '0.800',
    url: 'https://www.acmewidgets.co.uk',
  });

  test('a holding page holds a reviewed row back and counts it', async () => {
    const h = harness({
      rows: [reviewedRow],
      fetchSite: async (url) => live(url, holding),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({
      status: 'candidate',
      evidence: 'reviewed',
      confidence: '0.800',
    });
    expect(summary.noSiteThere).toBe(1);
  });

  test('is held while the host that served its page names no company of the row', async () => {
    const h = harness({
      rows: [reviewedRow],
      fetchSite: async (url) => ({
        ok: true,
        url: 'https://www.elsewhere-trading.co.uk/',
        html: page,
        attemptedUrl: url,
      }),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({
      status: 'candidate',
      evidence: 'reviewed',
    });
    expect(summary.noSiteThere).toBe(1);
  });

  test('is confirmed live, at its own tier, while its own host serves a real page', async () => {
    const h = harness({
      rows: [reviewedRow],
      fetchSite: async (url) => live(url, page),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({
      status: 'verified',
      evidence: 'reviewed',
      confidence: '0.800',
    });
    expect(summary.noSiteThere).toBe(0);
    expect(summary.demoted).toBe(0);
  });

  test('a site that does not answer once leaves it listed; a second time takes it off, with its tier kept', async () => {
    // Beside a row that answers: a pass no homepage has answered confirms no failure.
    const answers = row({
      companyNumber: '09999990',
      url: 'https://answers.example.co.uk',
      everChecked: true,
    });
    const after = async (failureCount: number) => {
      const h = harness({
        rows: [{ ...reviewedRow, failureCount }, answers],
        fetchSite: async (url) =>
          url === answers.url
            ? live(url)
            : { ok: false, reason: 'timeout', attemptedUrl: url },
      });
      await sweepWebsites(config(), h.deps);
      return h.applied.find((a) => a.row.url === reviewedRow.url)?.result;
    };
    expect(await after(0)).toMatchObject({
      status: 'verified',
      evidence: 'reviewed',
      failureCount: 1,
      checkedAt: false,
    });
    expect(await after(1)).toMatchObject({
      status: 'unreachable',
      evidence: 'reviewed',
      failureCount: 2,
      checkedAt: true,
    });
  });
});

describe('an owner’s pinned site whose homepage declines our crawler', () => {
  // Fortnum & Mason, December 2026: the homepage answers our crawler 301 with nowhere to go, and the terms page answers.
  const home = 'https://www.fortnumandmason.com';
  const terms = 'https://www.fortnumandmason.com/terms-and-conditions';
  const owners = (over: Partial<SweepRow> = {}): SweepRow =>
    row({
      companyNumber: '00084909',
      url: home,
      evidence: 'manual',
      confidence: '1.000',
      everChecked: true,
      evidenceUrl: terms,
      pinned: true,
      ...over,
    });
  const declined = (url: string, status = 301): FetchedPage => ({
    ok: false,
    reason: 'http_error',
    status,
    attemptedUrl: url,
  });
  const page = '<html><body><h1>Terms and Conditions</h1></body></html>';

  test('stays published while its proof page answers', async () => {
    const h = harness({
      rows: [owners()],
      fetchSite: async (url) => declined(url),
      fetchPage: async (url) => {
        h.fetchedPaths.push(url);
        return live(url, page);
      },
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.fetchedPaths).toEqual([terms]);
    expect(h.applied[0].result).toMatchObject({
      url: home,
      status: 'verified',
      evidence: 'manual',
      failureCount: 0,
      live: true,
    });
    expect(summary).toMatchObject({ keptOnProofPage: 1, live: 1, dead: 0 });
  });

  test('a row written off comes back the same way', async () => {
    const h = harness({
      rows: [owners({ status: 'dead', failureCount: 9, everChecked: false })],
      fetchSite: async (url) => declined(url),
      fetchPage: async (url) => live(url, page),
    });
    await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({
      status: 'verified',
      failureCount: 0,
    });
  });

  test('fails as any row does when the proof page will not answer either', async () => {
    const h = harness({
      rows: [owners()],
      fetchSite: async (url) => declined(url, 403),
      fetchPage: async (url) => declined(url, 403),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({
      failureCount: 1,
      live: false,
      checkedAt: false,
    });
    expect(summary).toMatchObject({ keptOnProofPage: 0, live: 0 });
  });

  test('a proof page that forwards to another site is not the site answering', async () => {
    const h = harness({
      rows: [owners()],
      fetchSite: async (url) => declined(url),
      fetchPage: async (url) => ({
        ok: true,
        url: 'https://domains-for-sale.example/fortnumandmason.com',
        html: page,
        attemptedUrl: url,
      }),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({ live: false, failureCount: 1 });
    expect(summary.keptOnProofPage).toBe(0);
  });

  test('a challenge served in place of the proof page is not an answer', async () => {
    const h = harness({
      rows: [owners()],
      fetchSite: async (url) => declined(url, 403),
      fetchPage: async (url) =>
        live(
          url,
          '<html><body>Just a moment... Checking your browser</body></html>',
        ),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({ live: false, failureCount: 1 });
    expect(summary.keptOnProofPage).toBe(0);
  });

  test.each([
    ['an address the owner did not pin', owners({ pinned: false })],
    [
      'a tier whose proof the sweep reads on the homepage',
      owners({ evidence: 'postcode_on_page', confidence: '0.850' }),
    ],
    ['a row with no proof page', owners({ evidenceUrl: null })],
    [
      'a proof page that is the homepage itself',
      owners({ evidenceUrl: `${home}/` }),
    ],
    [
      'a proof page on another site',
      owners({ evidenceUrl: 'https://www.fortnumandmason.co.uk/terms' }),
    ],
  ])('asks nothing more of %s', async (_label, pinnedRow) => {
    const h = harness({
      rows: [pinnedRow],
      fetchSite: async (url) => declined(url),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.fetchedPaths).toEqual([]);
    expect(h.applied[0].result).toMatchObject({ live: false, failureCount: 1 });
    expect(summary.keptOnProofPage).toBe(0);
  });

  test.each([
    ['a homepage that is gone', declined(home, 404)],
    ['a server error', declined(home, 500)],
    [
      'a domain that does not resolve',
      {
        ok: false,
        reason: 'dns_or_refused',
        attemptedUrl: home,
      } as FetchedPage,
    ],
    [
      'a robots ban',
      {
        ok: false,
        reason: 'blocked_by_robots',
        attemptedUrl: home,
      } as FetchedPage,
    ],
  ])('asks nothing more after %s', async (_label, failure) => {
    const h = harness({
      rows: [owners()],
      fetchSite: async () => failure,
    });
    await sweepWebsites(config(), h.deps);
    expect(h.fetchedPaths).toEqual([]);
    expect(h.applied[0].result).toMatchObject({ live: false, failureCount: 1 });
  });

  test('a row kept this way does not count toward the stop for broken egress', async () => {
    const dead = Array.from({ length: SYSTEMIC_FAILURE_STREAK - 1 }, (_, i) =>
      row({
        companyNumber: `0000000${i}`.slice(-8),
        url: `https://dead${i}.example.co.uk`,
      }),
    );
    const h = harness({
      rows: [
        ...dead,
        owners(),
        row({
          companyNumber: '09999999',
          url: 'https://dead-last.example.co.uk',
        }),
      ],
      fetchSite: async (url) =>
        url === home
          ? declined(url)
          : { ok: false, reason: 'dns_or_refused', attemptedUrl: url },
      fetchPage: async (url) => live(url, page),
    });
    const summary = await sweepWebsites(config({ maxRows: 50 }), h.deps);
    expect(summary.systemicAbort).toBe(false);
    expect(summary.keptOnProofPage).toBe(1);
  });
});

describe('an owner’s pinned site whose robots.txt keeps our reader out', () => {
  const owners = (over: Partial<SweepRow> = {}): SweepRow =>
    row({
      evidence: 'manual',
      confidence: '1.000',
      everChecked: true,
      pinned: true,
      verifiedDaysAgo: 35,
      ...over,
    });
  const closed =
    (ownBan?: boolean) =>
    async (url: string): Promise<FetchedPage> => ({
      ok: false,
      reason: 'blocked_by_robots',
      attemptedUrl: url,
      ownBan,
    });

  test('stays listed and is counted, and nothing more is asked of the site', async () => {
    const h = harness({
      rows: [
        owners(),
        owners({ companyNumber: '09999991', failureCount: 1 }),
        owners({ companyNumber: '09999992', pinned: false }),
        owners({ companyNumber: '09999993', verifiedDaysAgo: null }),
      ],
      fetchSite: closed(true),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.fetchedPaths).toEqual([]);
    expect(summary).toMatchObject({
      robotsBlocked: 4,
      keptOnOwnersWord: 2,
      leftAfterOneFailure: 2,
      secondReadFailed: 0,
      live: 0,
      dead: 0,
    });
    const kept = h.applied.filter(
      (a) => (a.result as RevalidateResult).keptOnOwnersWord,
    );
    expect(kept).toHaveLength(2);
    for (const { result } of kept) {
      expect(result).toMatchObject({
        status: 'verified',
        failureCount: 0,
        checkedAt: true,
        verified: false,
      });
    }
  });

  test('a ban met where the site forwards to takes it off at the second read', async () => {
    const h = harness({
      rows: [owners({ failureCount: 1 })],
      fetchSite: closed(),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.applied[0].result).toMatchObject({ status: 'unreachable' });
    expect(summary).toMatchObject({ keptOnOwnersWord: 0, secondReadFailed: 1 });
  });
});

describe('a site that answers our crawler with a challenge', () => {
  // December 2026: 574 proved rows of mapped companies were written off while their hosts answered our crawler with a refusal.
  const home = 'https://www.example.co.uk';
  const proved = (over: Partial<SweepRow> = {}): SweepRow =>
    row({
      url: home,
      evidence: 'crn_on_page',
      confidence: '0.990',
      everChecked: true,
      evidenceUrl: `${home}/terms`,
      verifiedDaysAgo: 60,
      ...over,
    });
  const challenge = (url: string): FetchedPage => ({
    ok: false,
    reason: 'http_error',
    status: 403,
    attemptedUrl: url,
    challenged: true,
  });
  const refusal = (url: string): FetchedPage => ({
    ok: false,
    reason: 'http_error',
    status: 403,
    attemptedUrl: url,
  });

  test('a listed row stays listed on its earlier proof, and nothing more is asked of the site', async () => {
    const h = harness({
      rows: [proved()],
      fetchSite: async (url) => challenge(url),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(h.fetchedPaths).toEqual([]);
    expect(h.applied[0].result).toMatchObject({
      url: home,
      status: 'verified',
      evidence: 'crn_on_page',
      failureCount: 0,
      verified: false,
      live: false,
      earlierProof: 'kept',
    });
    expect(summary).toMatchObject({
      challenged: 1,
      keptOnEarlierProof: 1,
      relisted: 0,
      live: 0,
      dead: 0,
      updated: 1,
    });
  });

  test('a refusal that names no challenge is a failed read like any other: counted once, off at the second', async () => {
    // Beside a row that answers: a pass no homepage has answered confirms no failure.
    const answers = row({
      companyNumber: '09999990',
      url: 'https://answers.example.co.uk',
      everChecked: true,
    });
    const after = async (failureCount: number) => {
      const h = harness({
        rows: [proved({ failureCount }), answers],
        fetchSite: async (url) =>
          url === answers.url ? live(url) : refusal(url),
      });
      const summary = await sweepWebsites(config(), h.deps);
      expect(summary).toMatchObject({ challenged: 0, keptOnEarlierProof: 0 });
      return h.applied.find((a) => a.row.url === home)?.result;
    };
    expect(await after(0)).toMatchObject({
      status: 'verified',
      failureCount: 1,
      checkedAt: false,
    });
    expect(await after(1)).toMatchObject({
      status: 'unreachable',
      failureCount: 2,
      checkedAt: true,
    });
  });

  test('a challenge is counted whatever becomes of the row', async () => {
    const h = harness({
      rows: [
        proved(),
        proved({
          companyNumber: '09999991',
          evidence: 'registry',
          confidence: '0.950',
        }),
        proved({ companyNumber: '09999992', verifiedDaysAgo: null }),
        proved({ companyNumber: '09999993', verifiedDaysAgo: 366 }),
      ],
      fetchSite: async (url) => challenge(url),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary).toMatchObject({ challenged: 4, keptOnEarlierProof: 1 });
    // The first is kept and stamped; the others are failed reads, counted and left for the next pass.
    expect(
      h.applied.map((a) => {
        const r = a.result as RevalidateResult;
        return [r.earlierProof ?? '-', r.failureCount, r.checkedAt];
      }),
    ).toEqual([
      ['kept', 0, true],
      ['-', 1, false],
      ['-', 1, false],
      ['-', 1, false],
    ]);
  });

  // A site no pass has checked still comes off at its second challenged read, as two reviewed sites did in December 2026.
  test.each([
    ['reviewed', '0.800'],
    ['assessed', '0.750'],
  ] as const)(
    '%s: a site a pass has checked stays listed with no proof page; one never checked is a failed read',
    async (evidence, confidence) => {
      const chosen = (over: Partial<SweepRow> = {}): SweepRow =>
        row({
          url: home,
          evidence,
          confidence,
          everChecked: true,
          evidenceUrl: null,
          verifiedDaysAgo: 7,
          ...over,
        });
      const h = harness({
        rows: [
          chosen(),
          chosen({ companyNumber: '09999991', everChecked: false }),
          chosen({ companyNumber: '09999992', verifiedDaysAgo: null }),
        ],
        fetchSite: async (url) => challenge(url),
      });
      const summary = await sweepWebsites(config(), h.deps);
      expect(h.fetchedPaths).toEqual([]);
      expect(summary).toMatchObject({
        challenged: 3,
        keptOnEarlierProof: 1,
        leftAfterOneFailure: 2,
        updated: 3,
      });
      expect(
        h.applied.map((a) => {
          const r = a.result as RevalidateResult;
          return [r.status, r.earlierProof ?? '-', r.failureCount, r.checkedAt];
        }),
      ).toEqual([
        ['verified', 'kept', 0, true],
        ['verified', '-', 1, false],
        ['verified', '-', 1, false],
      ]);

      // The second challenged read takes off the one no pass has checked, and keeps the one a pass has.
      const second = harness({
        rows: [
          chosen({
            companyNumber: '09999991',
            everChecked: false,
            failureCount: 1,
          }),
          chosen(),
        ],
        fetchSite: async (url) => challenge(url),
      });
      const after = await sweepWebsites(config(), second.deps);
      expect(after).toMatchObject({
        keptOnEarlierProof: 1,
        secondReadFailed: 1,
      });
      expect(
        second.applied.map((a) => (a.result as RevalidateResult).status),
      ).toEqual(['verified', 'unreachable']);
    },
  );

  test('a row written off stays off on a scheduled pass, and an operator’s pass puts it back', async () => {
    const writtenOff = proved({
      status: 'dead',
      failureCount: 4,
      everChecked: false,
    });
    const scheduled = harness({
      rows: [writtenOff],
      fetchSite: async (url) => challenge(url),
    });
    const before = await sweepWebsites(config(), scheduled.deps);
    expect(scheduled.applied[0].result).toMatchObject({
      status: 'dead',
      failureCount: 5,
    });
    expect(before).toMatchObject({ challenged: 1, relisted: 0, dead: 1 });

    const operators = harness({
      rows: [writtenOff],
      fetchSite: async (url) => challenge(url),
    });
    const after = await sweepWebsites(
      config({ relistChallenged: true }),
      operators.deps,
    );
    expect(operators.applied[0].result).toMatchObject({
      status: 'verified',
      failureCount: 0,
      verified: false,
      earlierProof: 'relisted',
    });
    expect(after).toMatchObject({
      challenged: 1,
      relisted: 1,
      keptOnEarlierProof: 0,
      dead: 0,
    });
  });

  test('a dry run previews the same verdict and writes nothing', async () => {
    const h = harness({
      rows: [proved()],
      fetchSite: async (url) => challenge(url),
    });
    const summary = await sweepWebsites(config({ dryRun: true }), h.deps);
    expect(summary).toMatchObject({ keptOnEarlierProof: 1, updated: 0 });
    expect(h.applied).toEqual([]);
  });

  test('a row kept this way does not count toward the stop for broken egress', async () => {
    const dead = Array.from({ length: SYSTEMIC_FAILURE_STREAK - 1 }, (_, i) =>
      row({
        companyNumber: `0000000${i}`.slice(-8),
        url: `https://dead${i}.example.co.uk`,
      }),
    );
    const h = harness({
      rows: [
        ...dead,
        proved(),
        row({
          companyNumber: '09999999',
          url: 'https://dead-last.example.co.uk',
        }),
      ],
      fetchSite: async (url) =>
        url === home
          ? challenge(url)
          : { ok: false, reason: 'dns_or_refused', attemptedUrl: url },
    });
    const summary = await sweepWebsites(config({ maxRows: 50 }), h.deps);
    expect(summary.systemicAbort).toBe(false);
    expect(summary.keptOnEarlierProof).toBe(1);
  });
});

describe('a site whose read fails once', () => {
  // December 2026: of 1,150 rows one failed read had taken off, 708 answered a second read.
  const timedOut = (url: string): FetchedPage => ({
    ok: false,
    reason: 'timeout',
    attemptedUrl: url,
  });
  const at = (host: string, over: Partial<SweepRow> = {}): SweepRow =>
    row({
      companyNumber: `0999999${host.length}`,
      url: `https://${host}.example.co.uk`,
      ...over,
    });
  /** What each write carried: the status, the failures counted, whether the check is stamped. */
  const written = (h: Harness) =>
    h.applied.map((a) => {
      const r = a.result as RevalidateResult;
      return [r.status, r.failureCount, r.checkedAt];
    });

  test('is left as it was and counted, and the run says how its reads failed', async () => {
    const h = harness({
      rows: [at('a'), at('bb'), at('ccc'), at('dddd')],
      fetchSite: async (url) => {
        if (url.includes('//bb.')) return timedOut(url);
        if (url.includes('//dddd.')) return timedOut(url);
        if (url.includes('//ccc.')) {
          return {
            ok: false,
            reason: 'http_error',
            status: 503,
            attemptedUrl: url,
          };
        }
        return live(url);
      },
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary).toMatchObject({
      live: 1,
      dead: 0,
      updated: 4,
      leftAfterOneFailure: 3,
      secondReadLive: 0,
      secondReadFailed: 0,
      failedBy: { timeout: 2, http_503: 1 },
    });
    expect(written(h)).toEqual([
      ['verified', 0, true],
      ['verified', 1, false],
      ['verified', 1, false],
      ['verified', 1, false],
    ]);
  });

  test('read again by the next pass, it is cleared when it answers and taken off when it does not', async () => {
    const h = harness({
      rows: [at('a', { failureCount: 1 }), at('bb', { failureCount: 1 })],
      fetchSite: async (url) =>
        url.includes('//bb.') ? timedOut(url) : live(url),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary).toMatchObject({
      live: 1,
      leftAfterOneFailure: 0,
      secondReadLive: 1,
      secondReadFailed: 1,
      failedBy: { timeout: 1 },
    });
    expect(written(h)).toEqual([
      ['verified', 0, true],
      ['unreachable', 2, true],
    ]);
  });

  test('a row an earlier pass took off is not a second read: it was never left', async () => {
    const h = harness({
      rows: [
        at('a', { status: 'unreachable', failureCount: 2 }),
        at('bb', { status: 'unreachable', failureCount: 2 }),
        at('ccc', { status: 'unreachable', failureCount: 1 }),
      ],
      fetchSite: async (url) =>
        url.includes('//a.') ? live(url) : timedOut(url),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary).toMatchObject({
      live: 1,
      dead: 1,
      leftAfterOneFailure: 0,
      secondReadLive: 0,
      secondReadFailed: 0,
    });
    expect(written(h)).toEqual([
      ['verified', 0, true],
      ['dead', 3, true],
      ['unreachable', 2, true],
    ]);
  });

  test('a challenge its proof stands through is neither: the row is kept, its failure cleared', async () => {
    const home = 'https://a.example.co.uk';
    const h = harness({
      rows: [
        at('a', {
          evidence: 'crn_on_page',
          confidence: '0.990',
          everChecked: true,
          evidenceUrl: `${home}/terms`,
          verifiedDaysAgo: 60,
          failureCount: 1,
        }),
      ],
      fetchSite: async (url) => ({
        ok: false,
        reason: 'http_error',
        status: 403,
        attemptedUrl: url,
        challenged: true,
      }),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary).toMatchObject({
      keptOnEarlierProof: 1,
      leftAfterOneFailure: 0,
      secondReadLive: 0,
      secondReadFailed: 0,
      failedBy: { http_403: 1 },
    });
    expect(written(h)).toEqual([['verified', 0, true]]);
  });

  test('a pass whose egress is broken still stops, and takes nothing off on the way', async () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      row({ companyNumber: String(i).padStart(8, '0') }),
    );
    const h = harness({
      rows,
      fetchSite: async (url) => ({
        ok: false,
        reason: 'dns_or_refused',
        attemptedUrl: url,
      }),
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary.systemicAbort).toBe(true);
    expect(summary.leftAfterOneFailure).toBe(SYSTEMIC_FAILURE_STREAK);
    expect(summary.failedBy).toEqual({
      dns_or_refused: SYSTEMIC_FAILURE_STREAK,
    });
    expect(new Set(written(h).map((w) => w.join('/')))).toEqual(
      new Set(['verified/1/false']),
    );
  });

  test('second reads are read after the rest of the slice, though the selection takes them first', async () => {
    const read: string[] = [];
    const h = harness({
      rows: [
        at('a', { failureCount: 1 }),
        at('ccc', { failureCount: 1 }),
        at('bb'),
        at('dddd'),
      ],
      fetchSite: async (url) => {
        read.push(new URL(url).host.split('.')[0]);
        return live(url);
      },
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(read).toEqual(['bb', 'dddd', 'a', 'ccc']);
    expect(summary).toMatchObject({ selected: 4, live: 4, secondReadLive: 2 });
  });

  /** Rows that wait on a second read and rows that do not, as the selection orders them: the waiting ones first. */
  const slice = (waiting: number, fresh: number): SweepRow[] => [
    ...Array.from({ length: waiting }, (_, i) =>
      row({
        companyNumber: `0888${String(i).padStart(4, '0')}`,
        url: `https://waiting${i}.example.co.uk`,
        failureCount: 1,
      }),
    ),
    ...Array.from({ length: fresh }, (_, i) =>
      row({
        companyNumber: `0777${String(i).padStart(4, '0')}`,
        url: `https://fresh${i}.example.co.uk`,
      }),
    ),
  ];
  const noAnswer = (url: string): FetchedPage => ({
    ok: false,
    reason: 'dns_or_refused',
    attemptedUrl: url,
  });

  test('a run of second reads that all fail does not stop a pass whose egress works', async () => {
    // Read at the head of a pass, sites that have gone for good would look like the pass's own network failing.
    const waiting = SYSTEMIC_FAILURE_STREAK + 5;
    const h = harness({
      rows: slice(waiting, 5),
      fetchSite: async (url) =>
        url.includes('//waiting') ? noAnswer(url) : live(url),
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary).toMatchObject({
      systemicAbort: false,
      live: 5,
      secondReadFailed: waiting,
      updated: waiting + 5,
    });
  });

  test('a pass whose egress is broken stops before it reaches a second read, so it takes none off', async () => {
    const h = harness({
      rows: slice(5, SYSTEMIC_FAILURE_STREAK + 5),
      fetchSite: async (url) => noAnswer(url),
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary).toMatchObject({
      systemicAbort: true,
      leftAfterOneFailure: SYSTEMIC_FAILURE_STREAK,
      secondReadFailed: 0,
    });
    // Every row it wrote was a first failure, left as it was.
    expect(h.applied.map((a) => a.row.failureCount)).toEqual(
      Array.from({ length: SYSTEMIC_FAILURE_STREAK }, () => 0),
    );
    expect(new Set(written(h).map((w) => w.join('/')))).toEqual(
      new Set(['verified/1/false']),
    );
  });

  test('a pass no homepage has answered confirms no failure: a second read that fails is left waiting, unwritten', async () => {
    // One row that does not wait and twenty that do, and nothing answers.
    const h = harness({
      rows: slice(20, 1),
      fetchSite: async (url) => noAnswer(url),
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary).toMatchObject({
      leftAfterOneFailure: 1,
      secondReadFailed: 0,
      secondReadHeld: 20,
      updated: 1,
      dead: 0,
    });
    // Its one write is the first failure of the row that did not wait.
    expect(written(h)).toEqual([['verified', 1, false]]);
    expect(h.applied.map((a) => a.row.failureCount)).toEqual([0]);
  });

  test('second reads never feed the stop for broken egress, so the oldest of them cannot stall every pass', async () => {
    // A slice of second reads alone, its oldest gone for good: counted toward the stop, they would end each pass before it wrote a row, and lead the next one.
    const gone = SYSTEMIC_FAILURE_STREAK + 1;
    const first = harness({
      rows: slice(gone + 4, 0),
      fetchSite: async (url) => {
        const at = Number(/waiting(\d+)\./.exec(url)?.[1]);
        return at < gone ? noAnswer(url) : live(url);
      },
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), first.deps);
    expect(summary).toMatchObject({
      systemicAbort: false,
      secondReadHeld: gone,
      secondReadLive: 4,
      secondReadFailed: 0,
      updated: 4,
    });
    // The next pass has rows that do not wait: they answer first, and the ones gone for good come off.
    const next = harness({
      rows: slice(gone, 3),
      fetchSite: async (url) =>
        url.includes('//waiting') ? noAnswer(url) : live(url),
    });
    expect(
      await sweepWebsites(config({ maxRows: 60 }), next.deps),
    ).toMatchObject({
      systemicAbort: false,
      secondReadHeld: 0,
      secondReadFailed: gone,
      updated: gone + 3,
    });
  });

  test('a pass whose rows that do not wait all fail still stops, with nothing taken off', async () => {
    const h = harness({
      rows: slice(6, SYSTEMIC_FAILURE_STREAK),
      fetchSite: async (url) => noAnswer(url),
    });
    const summary = await sweepWebsites(config({ maxRows: 60 }), h.deps);
    expect(summary).toMatchObject({
      systemicAbort: true,
      leftAfterOneFailure: SYSTEMIC_FAILURE_STREAK,
      secondReadFailed: 0,
      secondReadHeld: 0,
    });
  });

  test('once a homepage has answered in the pass, a second read that fails is written', async () => {
    // A slice of second reads alone: two fail before one answers, and one fails after it.
    const h = harness({
      rows: slice(4, 0),
      fetchSite: async (url) =>
        url.includes('//waiting2.') ? live(url) : noAnswer(url),
    });
    const summary = await sweepWebsites(config(), h.deps);
    expect(summary).toMatchObject({
      systemicAbort: false,
      secondReadHeld: 2,
      secondReadLive: 1,
      secondReadFailed: 1,
      updated: 2,
    });
    expect(h.applied.map((a) => a.row.url)).toEqual([
      'https://waiting2.example.co.uk',
      'https://waiting3.example.co.uk',
    ]);
    expect(written(h)).toEqual([
      ['verified', 0, true],
      ['unreachable', 2, true],
    ]);
  });

  test.each([403, 404, 500])(
    'a host that answers %i has answered: its second failure is the site’s, and is written whatever else has answered',
    async (status) => {
      // One origin serves hundreds of adjacent rows: held, a slice of them refusing twice would be every slice from then on.
      const h = harness({
        rows: slice(3, 0),
        fetchSite: async (url) => ({
          ok: false,
          reason: 'http_error',
          status,
          attemptedUrl: url,
        }),
      });
      const summary = await sweepWebsites(config(), h.deps);
      expect(summary).toMatchObject({
        secondReadHeld: 0,
        secondReadFailed: 3,
        updated: 3,
      });
      expect(written(h)).toEqual([
        ['unreachable', 2, true],
        ['unreachable', 2, true],
        ['unreachable', 2, true],
      ]);
    },
  );

  test('a slice’s worth of second reads that never answer does not keep a pass from the rest', async () => {
    // The table as the selection reads it: second reads first, up to half the slice, then the oldest of the rest.
    type Stored = SweepRow & { checked: number };
    const table: Stored[] = [
      ...slice(10, 0).map((r, i) => ({ ...r, checked: i })),
      ...slice(0, 12).map((r, i) => ({ ...r, checked: 100 + i })),
    ];
    let clock = 1000;
    const waits = (r: SweepRow) => awaitsSecondRead(r);
    const selectRows = async (maxRows: number) => {
      const byAge = [...table].sort((a, b) => a.checked - b.checked);
      const waiting = byAge.filter(waits).slice(0, secondReadCap(maxRows));
      const rest = byAge.filter((r) => !waits(r));
      return [...waiting, ...rest].slice(0, maxRows);
    };
    const read: string[][] = [];
    for (let pass = 0; pass < 4; pass++) {
      const seen: string[] = [];
      const h = harness({
        selectRows,
        fetchSite: async (url) => {
          seen.push(url.includes('//waiting') ? 'w' : 'f');
          return url.includes('//waiting') ? noAnswer(url) : live(url);
        },
        applyResult: async (r, result) => {
          const stored = table.find((s) => s.companyNumber === r.companyNumber);
          if (!stored) return false;
          stored.status = result.status;
          stored.failureCount = result.failureCount;
          if (result.checkedAt) stored.checked = clock++;
          return true;
        },
      });
      const summary = await sweepWebsites(config({ maxRows: 6 }), h.deps);
      expect(summary.systemicAbort, `pass ${pass}`).toBe(false);
      read.push(seen);
    }
    // Every pass reads rows that do not wait, first, and takes three second reads off after them.
    expect(read.map((seen) => seen.join(''))).toEqual([
      'fffwww',
      'fffwww',
      'fffwww',
      'fffffw',
    ]);
    expect(table.filter(waits)).toEqual([]);
    expect(table.filter((r) => r.status === 'unreachable')).toHaveLength(10);
  });

  test('a held second read says so in an operator’s log', async () => {
    const h = harness({
      rows: slice(1, 0),
      fetchSite: async (url) => noAnswer(url),
    });
    await sweepWebsites(config({ logRows: true }), h.deps);
    expect(
      h.logs.some((l) => l.includes('not written: no homepage has answered')),
    ).toBe(true);
  });

  test('a dry run counts the same and writes nothing', async () => {
    const h = harness({
      rows: [at('a'), at('bb', { failureCount: 1 }), at('ccc')],
      fetchSite: async (url) =>
        url.includes('//ccc.') ? live(url) : timedOut(url),
    });
    const summary = await sweepWebsites(config({ dryRun: true }), h.deps);
    expect(summary).toMatchObject({
      leftAfterOneFailure: 1,
      secondReadFailed: 1,
      secondReadHeld: 0,
      updated: 0,
    });
    expect(h.applied).toEqual([]);
  });
});

describe('describeFailures', () => {
  test('lists the kinds by count, then by name', () => {
    expect(
      describeFailures({ timeout: 2, http_403: 5, dns_or_refused: 2 }),
    ).toBe('http_403 5, dns_or_refused 2, timeout 2');
  });

  test('says when no read failed', () => {
    expect(describeFailures({})).toBe('none');
  });
});
