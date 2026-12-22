import { describe, expect, test } from 'bun:test';

import type { ListedReviewed } from '../../src/lib/websites/reviewed-run.ts';
import type { ReviewedPage } from '../../src/lib/websites/reviewed.ts';
import { type RunDeps, runReviewed } from './reviewed-apply.ts';
import type { ReviewedArgs } from './reviewed-args.ts';

const site = 'https://www.harrowbyjoinery.co.uk';

const args = (over: Partial<ReviewedArgs> = {}): ReviewedArgs => ({
  list: 'reviewed.json',
  backup: undefined,
  report: undefined,
  apply: false,
  confirm: false,
  delayMs: 0,
  ...over,
});

const entry = (companyNumber: string) => ({
  companyNumber,
  url: site,
  linkUrl: null,
  fact: 'a director is named on the team page',
});

const listed = (
  companyNumber: string,
  over: Partial<ListedReviewed['row']> = {},
): ListedReviewed => ({
  companyNumber,
  stored: { company_number: companyNumber, url: null, source: 'search' },
  rowHash: `hash-${companyNumber}`,
  row: {
    source: 'search',
    status: 'none',
    evidence: 'none',
    url: null,
    reviewedUrl: null,
    linkUrl: null,
    rejectedSites: [],
    candidates: [`${site}/about`],
    companyStatus: 'active',
    companyName: 'Harrowby Joinery Ltd',
    sponsorNames: [],
    ...over,
  },
});

const real = (url: string): ReviewedPage => ({
  ok: true,
  url,
  html: `<html><body><p>${'x'.repeat(600)}</p></body></html>`,
});

/** A run's dependencies over the given list and rows, recording what it did. */
function harness(
  list: unknown,
  rows: ListedReviewed[],
  over: Partial<RunDeps> = {},
) {
  const did: string[] = [];
  const logs: string[] = [];
  const errors: string[] = [];
  const backups: { path: string; stored: Record<string, unknown>[] }[] = [];
  const reports: { path: string; text: string }[] = [];
  const deps: RunDeps = {
    exists: async () => false,
    readList: async (path) => {
      did.push(`list ${path}`);
      return list;
    },
    read: async () => {
      did.push('read');
      return rows;
    },
    crowdedHosts: async () => {
      did.push('crowded');
      return new Set<string>();
    },
    fetchSite: async (url) => {
      did.push('fetch');
      return real(`${url}/`);
    },
    fetchPage: async (url) => real(url),
    sleep: async () => {},
    heldElsewhere: async () => 0,
    backupTo: (path) => async (stored) => {
      did.push('backup');
      backups.push({ path, stored });
    },
    write: async (row) => {
      did.push(`write ${row.companyNumber}`);
      return 'written';
    },
    confirm: async (row) => {
      did.push(`confirm ${row.companyNumber}`);
      return 'written';
    },
    writeReport: async (path, text) => {
      did.push('report');
      reports.push({ path, text });
    },
    log: (message) => logs.push(message),
    error: (message) => errors.push(message),
    ...over,
  };
  return { deps, did, logs, errors, backups, reports };
}

describe('runReviewed', () => {
  test('a dry run plans, reports and writes nothing', async () => {
    const h = harness(
      [entry('01234567'), entry('02222222')],
      [listed('01234567'), listed('02222222', { companyStatus: 'dissolved' })],
    );
    const code = await runReviewed(args({ report: 'out/report.json' }), h.deps);
    expect(code).toBe(0);
    expect(h.did).toEqual([
      'list reviewed.json',
      'crowded',
      'read',
      'fetch',
      'report',
    ]);
    expect(h.backups).toEqual([]);
    expect(h.did.filter((d) => d.startsWith('write'))).toEqual([]);
    expect(h.logs).toEqual([
      'listed: 2 {"ready":1,"link_dropped":0,"missing":0,"not_search":0,"taken":0,"inactive":1,"not_stored":0,"not_named":0,"unread":0,"directory":0,"served_elsewhere":0,"holding_page":0,"thin":0}',
      'shared: {"in_list":1,"with_other_rows":0}',
    ]);
    expect(h.errors).toEqual([]);
    expect(h.reports).toEqual([
      {
        path: 'out/report.json',
        text: JSON.stringify(
          [
            { companyNumber: '01234567', outcome: 'ready', linkDropped: false },
            {
              companyNumber: '02222222',
              outcome: 'inactive',
              linkDropped: false,
            },
          ],
          null,
          1,
        ),
      },
    ]);
  });

  test('a dry run never asks for a backup writer, whatever the plan holds', async () => {
    let asked = 0;
    const h = harness([entry('01234567')], [listed('01234567')], {
      backupTo: () => {
        asked += 1;
        return async () => {};
      },
    });
    expect(await runReviewed(args(), h.deps)).toBe(0);
    expect(asked).toBe(0);
    expect(h.did).not.toContain('write 01234567');
  });

  test('an apply backs up the rows it changes to the file given, then writes them', async () => {
    const rows = [listed('01234567')];
    const h = harness([entry('01234567'), entry('09999999')], rows);
    const code = await runReviewed(
      args({ apply: true, backup: 'out/backup.json' }),
      h.deps,
    );
    expect(code).toBe(0);
    expect(h.did).toEqual([
      'list reviewed.json',
      'crowded',
      'read',
      'fetch',
      'backup',
      'write 01234567',
    ]);
    expect(h.backups).toEqual([
      { path: 'out/backup.json', stored: [rows[0].stored] },
    ]);
    expect(h.logs.slice(2)).toEqual([
      'backed up: 1 rows',
      'applied: {"written":1,"changed":0,"failed":0,"not_attempted":0}',
    ]);
    expect(h.errors).toEqual([]);
  });

  test('a file already where the backup or the report would go stops the run before anything is read', async () => {
    for (const [taken, given] of [
      ['out/backup.json', args({ apply: true, backup: 'out/backup.json' })],
      ['out/report.json', args({ report: 'out/report.json' })],
      [
        'out/report.json',
        args({
          apply: true,
          backup: 'out/backup.json',
          report: 'out/report.json',
        }),
      ],
    ] as const) {
      const h = harness([entry('01234567')], [listed('01234567')], {
        exists: async (path) => path === taken,
      });
      expect(await runReviewed(given, h.deps)).toBe(1);
      expect(h.did).toEqual([]);
      expect(h.errors).toEqual([`${taken} already exists; use a new path`]);
    }
  });

  test('a list that cannot run stops before the database is read', async () => {
    const h = harness([{ companyNumber: '01234567', url: site }], []);
    expect(await runReviewed(args(), h.deps)).toBe(1);
    expect(h.did).toEqual(['list reviewed.json']);
    expect(h.errors).toEqual([
      'the list must be [{ companyNumber, url, linkUrl?, fact }]',
    ]);
  });

  test('an apply with nothing to write takes no backup and says so', async () => {
    const h = harness(
      [entry('01234567')],
      [listed('01234567', { source: 'cqc' })],
    );
    const code = await runReviewed(
      args({ apply: true, backup: 'out/backup.json' }),
      h.deps,
    );
    expect(code).toBe(0);
    expect(h.backups).toEqual([]);
    expect(h.logs.slice(2)).toEqual([
      'no backup was taken',
      'applied: {"written":0,"changed":0,"failed":0,"not_attempted":0}',
    ]);
  });

  test('a row changed since it was read fails the run, with its counts', async () => {
    const h = harness([entry('01234567')], [listed('01234567')], {
      write: async () => 'changed',
    });
    const code = await runReviewed(
      args({ apply: true, backup: 'out/backup.json' }),
      h.deps,
    );
    expect(code).toBe(1);
    expect(h.logs.at(-1)).toBe(
      'applied: {"written":0,"changed":1,"failed":0,"not_attempted":0}',
    );
    expect(h.errors).toHaveLength(1);
  });

  test('a write that throws stops the run with the counts so far, and a failed exit', async () => {
    const numbers = ['01234567', '02222222', '03333333'];
    const h = harness(
      numbers.map((n, i) => ({
        ...entry(n),
        url: `https://www.harrowbyjoinery${i}.co.uk`,
      })),
      numbers.map((n, i) =>
        listed(n, {
          candidates: [`https://www.harrowbyjoinery${i}.co.uk/`],
          companyName: `Harrowby Joinery${i} Ltd`,
        }),
      ),
      {
        write: async (row) => {
          if (row.companyNumber === '02222222')
            throw new Error('socket closed');
          return 'written';
        },
      },
    );
    const code = await runReviewed(
      args({ apply: true, backup: 'out/backup.json' }),
      h.deps,
    );
    expect(code).toBe(1);
    expect(h.logs.slice(2)).toEqual([
      'backed up: 3 rows',
      'applied: {"written":1,"changed":0,"failed":1,"not_attempted":1}',
    ]);
    expect(h.errors).toEqual([
      'a write failed and the run stopped: Error: socket closed',
    ]);
  });

  test('a failed backup writes nothing and says no backup was taken', async () => {
    const h = harness([entry('01234567')], [listed('01234567')], {
      backupTo: () => async () => {
        throw new Error('EACCES');
      },
    });
    const code = await runReviewed(
      args({ apply: true, backup: 'out/backup.json' }),
      h.deps,
    );
    expect(code).toBe(1);
    expect(h.did.filter((d) => d.startsWith('write'))).toEqual([]);
    expect(h.logs.slice(2)).toEqual([
      'no backup was taken',
      'applied: {"written":0,"changed":0,"failed":0,"not_attempted":1}',
    ]);
    expect(h.errors).toEqual([
      'nothing was written, as the backup failed: EACCES',
    ]);
  });

  test('an apply with no backup path writes nothing', async () => {
    // The argument reader refuses this; the run does not lean on it.
    const h = harness([entry('01234567')], [listed('01234567')]);
    expect(await runReviewed(args({ apply: true }), h.deps)).toBe(1);
    expect(h.did.filter((d) => d.startsWith('write'))).toEqual([]);
    expect(h.backups).toEqual([]);
  });

  test('prints counts only: no company number, site or fact reaches a line', async () => {
    const h = harness(
      [entry('01234567'), entry('02222222'), entry('09999999')],
      [
        listed('01234567'),
        listed('02222222', { url: site, status: 'verified' }),
      ],
    );
    await runReviewed(args({ apply: true, backup: 'out/backup.json' }), h.deps);
    const printed = [...h.logs, ...h.errors].join('\n');
    for (const secret of [
      '01234567',
      '02222222',
      '09999999',
      'harrowbyjoinery',
      'a director is named',
      'Harrowby',
    ]) {
      expect(printed).not.toContain(secret);
    }
  });

  test('the pause before each fetch is the one asked for', async () => {
    const pauses: number[] = [];
    const h = harness([entry('01234567')], [listed('01234567')], {
      sleep: async (ms) => {
        pauses.push(ms);
      },
    });
    await runReviewed(args({ delayMs: 750 }), h.deps);
    expect(pauses).toEqual([750]);
  });

  test('the shared counts are the list’s own and the sites to be written against other rows', async () => {
    const asked: unknown[] = [];
    const h = harness(
      [entry('01234567'), entry('02222222')],
      [listed('01234567'), listed('02222222', { source: 'cqc' })],
      {
        heldElsewhere: async (urls, companyNumbers) => {
          asked.push({ urls, companyNumbers });
          return 4;
        },
      },
    );
    await runReviewed(args(), h.deps);
    // Only a site to be written is asked about, and never against a listed company.
    expect(asked).toEqual([
      { urls: [site], companyNumbers: ['01234567', '02222222'] },
    ]);
    expect(h.logs[1]).toBe('shared: {"in_list":1,"with_other_rows":4}');
  });

  describe('with --confirm', () => {
    const group = 'https://www.quillmere-care.example';
    const confirming = (companyNumber: string, url = group) => ({
      companyNumber,
      url,
      linkUrl: null,
      fact: 'the home is listed at its address',
    });
    const held = (companyNumber: string) =>
      listed(companyNumber, {
        source: 'cqc',
        status: 'verified',
        evidence: 'registry',
        url: group,
        candidates: null,
      });

    test('an apply marks the held sites with the confirming writer, never the other', async () => {
      const h = harness(
        [confirming('01234567'), confirming('02222222')],
        [held('01234567'), held('02222222')],
      );
      const code = await runReviewed(
        args({ confirm: true, apply: true, backup: 'out/backup.json' }),
        h.deps,
      );
      expect(code).toBe(0);
      expect(h.did).toEqual([
        'list reviewed.json',
        'read',
        'fetch',
        'fetch',
        'backup',
        'confirm 01234567',
        'confirm 02222222',
      ]);
      expect(h.backups.map((b) => b.path)).toEqual(['out/backup.json']);
      expect(h.logs).toEqual([
        'listed: 2 {"ready":2,"link_dropped":0,"missing":0,"not_held":0,"inactive":0,"moved":0,"rejected":0,"confirmed":0,"unread":0,"directory":0,"served_elsewhere":0,"holding_page":0,"thin":0}',
        'shared: {"in_list":1,"with_other_rows":0}',
        'backed up: 2 rows',
        'applied: {"written":2,"changed":0,"failed":0,"not_attempted":0}',
      ]);
    });

    test('a dry run plans and writes nothing, and reads no crowded hosts: the site is the row’s own', async () => {
      const h = harness([confirming('01234567')], [held('01234567')]);
      expect(await runReviewed(args({ confirm: true }), h.deps)).toBe(0);
      expect(h.did).toEqual(['list reviewed.json', 'read', 'fetch']);
    });

    test('takes an address with a path, which the other kind of list refuses', async () => {
      const branch = `${group}/homes/harrowby`;
      const row = listed('01234567', {
        source: 'cqc',
        status: 'verified',
        evidence: 'registry',
        url: branch,
        candidates: null,
      });
      const h = harness([confirming('01234567', branch)], [row]);
      expect(await runReviewed(args({ confirm: true }), h.deps)).toBe(0);
      expect(h.errors).toEqual([]);
      const plain = harness([confirming('01234567', branch)], [row]);
      expect(await runReviewed(args(), plain.deps)).toBe(1);
      expect(plain.errors).toEqual([
        'entry 1: url must be a site origin as a row stores it, https://host',
      ]);
      expect(plain.did).toEqual(['list reviewed.json']);
    });

    test('a list of sites for empty rows, run as confirming, marks nothing', async () => {
      // The wrong flag on the wrong list: every row refuses, so nothing is written.
      const h = harness([entry('01234567')], [listed('01234567')]);
      const code = await runReviewed(
        args({ confirm: true, apply: true, backup: 'out/backup.json' }),
        h.deps,
      );
      expect(code).toBe(0);
      expect(h.did).toEqual(['list reviewed.json', 'read']);
      expect(h.logs[0]).toContain('"ready":0');
      expect(h.logs[0]).toContain('"not_held":1');
      expect(h.logs.at(-2)).toBe('no backup was taken');
    });

    test('held sites run without --confirm are refused by every row and never written as a tier', async () => {
      const h = harness([confirming('01234567')], [held('01234567')]);
      const code = await runReviewed(
        args({ apply: true, backup: 'out/backup.json' }),
        h.deps,
      );
      expect(code).toBe(0);
      expect(h.did.filter((d) => /^(write|confirm)/.test(d))).toEqual([]);
      expect(h.logs[0]).toContain('"not_search":1');
    });
  });
});
