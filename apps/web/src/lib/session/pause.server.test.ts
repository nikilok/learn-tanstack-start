import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { Run } from '../ask/allowance.server';
import { networkCode } from '../page-limit/subjects.server';
import {
  beginStatement,
  pauseCode,
  pausedStatement,
  pauseHours,
  pruneStatement,
  sessionPauses,
} from './pause.server';

const SCOPE = '203.0.113.7';
const SECRET = 'test-secret-not-a-real-one';
const PRODUCTION = { VERCEL_ENV: 'production', SESSION_PAUSE_HOURS: '7' };
const CODE = pauseCode(SCOPE, SECRET, PRODUCTION);
const dialect = new PgDialect();

/** A statement's text as the driver would send it, on one line, and its values. */
function sent(statement: SQL) {
  const { sql, params } = dialect.sqlToQuery(statement);
  return { text: sql.replace(/\s+/g, ' ').trim(), params };
}

let failed: ReturnType<typeof spyOn>;
beforeEach(() => {
  failed = spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => failed.mockRestore());

/** A store that answers every statement with `rows`, recording what it was sent. */
function store(rows: unknown[] = []) {
  const ran: ReturnType<typeof sent>[] = [];
  const run: Run = async (statement) => {
    ran.push(sent(statement));
    return { rows };
  };
  return { run, ran };
}

describe('pauseHours', () => {
  test('a whole number of hours from one up is the length', () => {
    expect(pauseHours('1')).toBe(1);
    expect(pauseHours('7')).toBe(7);
    expect(pauseHours('9999')).toBe(9999);
  });

  test('unset, empty or anything else is no pause: one is never set by a value nobody meant', () => {
    for (const value of [
      undefined,
      '',
      '0',
      '-5',
      '07',
      '1.5',
      ' 7',
      '7 ',
      '7h',
      '10000',
    ])
      expect(pauseHours(value)).toBeNull();
  });
});

describe('pauseCode', () => {
  test('a fixed code for one scope, deployment and secret, never the scope itself', () => {
    expect(CODE).toMatch(/^production:[0-9a-f]{32}$/);
    expect(pauseCode(SCOPE, SECRET, PRODUCTION)).toBe(CODE);
    expect(CODE).not.toContain(SCOPE);
  });

  test('another scope, deployment or secret gives another code', () => {
    expect(pauseCode('203.0.113.8', SECRET, PRODUCTION)).not.toBe(CODE);
    expect(pauseCode(SCOPE, 'other', PRODUCTION)).not.toBe(CODE);
    const hash = (code: string) => code.split(':')[1];
    const preview = pauseCode(SCOPE, SECRET, { VERCEL_ENV: 'preview' });
    const local = pauseCode(SCOPE, SECRET, {});
    expect(preview).toMatch(/^preview:/);
    expect(local).toMatch(/^local:/);
    expect(new Set([CODE, preview, local].map(hash)).size).toBe(3);
  });

  test('is not the code page views are counted under', () => {
    expect(
      networkCode(SCOPE, { ...PRODUCTION, ENGAGE_TOKEN_SECRET: SECRET }),
    ).not.toBe(CODE);
  });
});

describe('the statements', () => {
  test('a pause is measured from its last beginning by the length it is read with, on the clock of the store', () => {
    const { text, params } = sent(pausedStatement(CODE, 7));
    expect(text).toBe(
      'SELECT 1 AS paused FROM session_pauses WHERE code = $1 AND begun_at > now() - make_interval(hours => $2::int)',
    );
    expect(params).toEqual([CODE, 7]);
  });

  test('beginning one again moves it to now', () => {
    const { text, params } = sent(beginStatement(CODE));
    expect(text).toBe(
      'INSERT INTO session_pauses (code, begun_at) VALUES ($1, now()) ON CONFLICT (code) DO UPDATE SET begun_at = now()',
    );
    expect(params).toEqual([CODE]);
  });

  test('only the pauses of one deployment that are over are deleted', () => {
    const { text, params } = sent(pruneStatement('production', 7));
    expect(text).toBe(
      "DELETE FROM session_pauses WHERE split_part(code, ':', 1) = $1 AND begun_at <= now() - make_interval(hours => $2::int)",
    );
    expect(params).toEqual(['production', 7]);
    expect(CODE.split(':')[0]).toBe('production');
  });
});

describe('sessionPauses', () => {
  test('none with no length set, so nothing is read or written', () => {
    const { run } = store();
    expect(sessionPauses(run, { VERCEL_ENV: 'production' })).toBeNull();
    expect(sessionPauses(run, { SESSION_PAUSE_HOURS: '' })).toBeNull();
  });

  test('a pause holds while the store has a row for it', async () => {
    expect(
      await sessionPauses(store([{ paused: 1 }]).run, PRODUCTION)?.paused(
        SCOPE,
        SECRET,
      ),
    ).toBe(true);
    expect(
      await sessionPauses(store([]).run, PRODUCTION)?.paused(SCOPE, SECRET),
    ).toBe(false);
  });

  test('each sends the code, or the deployment, and the length as set, never the scope itself', async () => {
    const { run, ran } = store();
    const pauses = sessionPauses(run, PRODUCTION);
    await pauses?.begin(SCOPE, SECRET);
    await pauses?.paused(SCOPE, SECRET);
    expect(ran).toEqual([
      sent(beginStatement(CODE)),
      sent(pruneStatement('production', 7)),
      sent(pausedStatement(CODE, 7)),
    ]);
    expect(JSON.stringify(ran)).not.toContain(SCOPE);
  });

  test('a pause stands when those that are over cannot be deleted, which is said as that', async () => {
    const ran: string[] = [];
    const run: Run = async (statement) => {
      const { text } = sent(statement);
      ran.push(text.split(' ')[0] ?? '');
      if (text.startsWith('DELETE')) throw new Error('canceled');
      return { rows: [] };
    };
    await sessionPauses(run, PRODUCTION)?.begin(SCOPE, SECRET);
    expect(ran).toEqual(['INSERT', 'DELETE']);
    expect(failed.mock.calls).toEqual([
      [
        '[session] pauses that are over may not have been deleted:',
        'Error: canceled',
      ],
    ]);
  });

  test('a read that fails, or takes too long, finds no pause, and each failure is said once without the scope', async () => {
    const down: Run = async () => {
      throw new Error('relation "session_pauses" does not exist');
    };
    const slow: Run = () => new Promise(() => {});
    for (const [run, reason] of [
      [down, 'does not exist'],
      [slow, 'no answer in 5 ms'],
    ] as const) {
      failed.mockClear();
      const pauses = sessionPauses(run, PRODUCTION, 5);
      await pauses?.begin(SCOPE, SECRET);
      expect(await pauses?.paused(SCOPE, SECRET)).toBe(false);
      const said = failed.mock.calls.map((call: unknown[]) => call.join(' '));
      expect(said).toHaveLength(2);
      expect(said[0]).toContain('[session] pause may not have been written:');
      expect(said[1]).toContain('[session] pause could not be read:');
      for (const line of said) {
        expect(line).toContain(reason);
        expect(line).not.toContain(SCOPE);
      }
    }
  });
});
