import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { Run } from '../ask/allowance.server';
import {
  coolingStatement,
  coolingUntil,
  countStatement,
  countView,
  createPruner,
  pruneStatement,
  viewAllowance,
  viewAllowances,
} from './allowance.server';
import { VIEW_WINDOW_SECONDS } from './limit';

const SUBJECT = 'production:page:device:93f2ab04c1d88e5f67a90b12c3d4e5f6';
const UNTIL = 1_800_000_000_000;
const ALLOWANCE = 120;
const dialect = new PgDialect();

/** A statement as the driver would send it. */
const sent = (statement: SQL) => dialect.sqlToQuery(statement);

/** A statement's text as sent, on one line. */
const flat = (statement: SQL) =>
  sent(statement).sql.replace(/\s+/g, ' ').trim();

// The span, the spent-row test and the next count as the statements splice them.
const SPAN = `interval '${VIEW_WINDOW_SECONDS} seconds'`;
const SPENT = `(u.cooldown_until IS NOT NULL OR u.window_started_at <= now() - ${SPAN})`;
const NEXT = `(CASE WHEN ${SPENT} THEN 1 ELSE u.views + 1 END)`;

/** Which of the module's statements one is, by its verb. */
const verb = (statement: SQL) => sent(statement).sql.trim().split(/\s+/)[0];

/** A store answering each statement from a queue for its verb, recording what it ran and with which values. */
function store(answers: {
  INSERT?: (unknown[] | Error)[];
  SELECT?: (unknown[] | Error)[];
  DELETE?: (unknown[] | Error)[];
}) {
  const ran: string[] = [];
  const params: unknown[][] = [];
  const run: Run = async (statement) => {
    const kind = verb(statement) as keyof typeof answers;
    ran.push(kind);
    params.push(sent(statement).params);
    const next = answers[kind]?.shift();
    if (next === undefined) throw new Error(`no ${kind} answer queued`);
    if (next instanceof Error) throw next;
    return { rows: next };
  };
  return { run, ran, params };
}

afterEach(() => {
  spyOn(console, 'error').mockRestore();
});

describe('viewAllowance', () => {
  test('a whole number from one up is the allowance', () => {
    expect(viewAllowance('1')).toBe(1);
    expect(viewAllowance('120')).toBe(120);
    expect(viewAllowance('999999999')).toBe(999_999_999);
  });

  test('unset is none', () => {
    expect(viewAllowance(undefined)).toBeNull();
  });

  test('empty or anything else is none: a limit is never set by a value nobody meant', () => {
    for (const value of [
      '',
      '0',
      '-5',
      '020',
      '2.5',
      '1e3',
      ' 120',
      '120 ',
      '1,200',
      'plenty',
      '1000000000',
    ])
      expect(viewAllowance(value)).toBeNull();
  });

  test('the largest allowance fits the column', () => {
    expect(999_999_999).toBeLessThan(2 ** 31 - 1);
  });
});

describe('viewAllowances', () => {
  test('each allowance is read from its own variable', () => {
    expect(
      viewAllowances({
        PAGE_DAILY_VIEWS: '120',
        PAGE_DAILY_VIEWS_DEVICE: '300',
        PAGE_DAILY_VIEWS_NETWORK: '2000',
      }),
    ).toEqual({ session: 120, device: 300, network: 2000 });
    expect(viewAllowances({ PAGE_DAILY_VIEWS: '120' })).toEqual({
      session: 120,
      device: null,
      network: null,
    });
    expect(viewAllowances({ PAGE_DAILY_VIEWS_DEVICE: '300' })).toEqual({
      session: null,
      device: 300,
      network: null,
    });
    expect(viewAllowances({ PAGE_DAILY_VIEWS_NETWORK: '2000' })).toEqual({
      session: null,
      device: null,
      network: 2000,
    });
  });

  test('with none set there is no limit', () => {
    expect(viewAllowances({})).toEqual({
      session: null,
      device: null,
      network: null,
    });
  });

  test('a wider allowance never falls back to the session one', () => {
    expect(
      viewAllowances({
        PAGE_DAILY_VIEWS: '120',
        PAGE_DAILY_VIEWS_DEVICE: '',
        PAGE_DAILY_VIEWS_NETWORK: 'lots',
      }),
    ).toEqual({ session: 120, device: null, network: null });
  });
});

describe('countStatement', () => {
  const text = flat(countStatement(SUBJECT, ALLOWANCE));

  test('binds the subject and the allowance, and splices the span', () => {
    expect(sent(countStatement(SUBJECT, ALLOWANCE)).params).toEqual([
      SUBJECT,
      ALLOWANCE,
      ALLOWANCE,
    ]);
    expect(text).toContain(SPAN);
  });

  test('a first view opens the window at one, with no cooldown unless one view is the allowance', () => {
    expect(text).toContain(
      `INSERT INTO page_usage AS u (subject, window_started_at, views, cooldown_until) VALUES ( $1, now(), 1, CASE WHEN 1 >= $2::int THEN now() + ${SPAN} END )`,
    );
  });

  test('a later view adds one, and a spent row starts again at one in a new window', () => {
    expect(text).toContain(
      `window_started_at = CASE WHEN ${SPENT} THEN now() ELSE u.window_started_at END`,
    );
    expect(text).toContain(`views = ${NEXT}`);
  });

  test('the view that brings the count to the allowance starts the cooldown, and any other leaves none', () => {
    expect(text).toContain(
      `cooldown_until = CASE WHEN ${NEXT} >= $3::int THEN now() + ${SPAN} END`,
    );
  });

  test('a subject waiting out a cooldown is left unwritten', () => {
    expect(text).toContain(
      'WHERE u.cooldown_until IS NULL OR u.cooldown_until <= now()',
    );
  });

  test('decides and writes in one statement, saying whether the allowance was reached', () => {
    expect(text.startsWith('INSERT INTO page_usage')).toBe(true);
    expect(text).toContain('ON CONFLICT (subject) DO UPDATE SET');
    expect(
      text.endsWith('RETURNING (u.cooldown_until IS NOT NULL)::int AS reached'),
    ).toBe(true);
  });
});

describe('coolingStatement', () => {
  test('reads only a cooldown still running, in epoch milliseconds', () => {
    const statement = coolingStatement(SUBJECT);
    expect(flat(statement)).toBe(
      'SELECT (extract(epoch FROM cooldown_until) * 1000)::bigint AS until FROM page_usage WHERE subject = $1 AND cooldown_until > now()',
    );
    expect(sent(statement).params).toEqual([SUBJECT]);
  });
});

describe('pruneStatement', () => {
  test('deletes a row whose cooldown has passed, or whose window has with no cooldown', () => {
    const statement = pruneStatement();
    expect(flat(statement)).toBe(
      `DELETE FROM page_usage WHERE cooldown_until <= now() OR (cooldown_until IS NULL AND window_started_at <= now() - ${SPAN})`,
    );
    expect(sent(statement).params).toEqual([]);
  });
});

describe('coolingUntil', () => {
  test('the time a waiting subject may view again', async () => {
    const { run } = store({ SELECT: [[{ until: String(UNTIL) }]] });
    expect(await coolingUntil(SUBJECT, run)).toBe(UNTIL);
  });

  test('null when the subject is not waiting, or the time cannot be read', async () => {
    expect(await coolingUntil(SUBJECT, store({ SELECT: [[]] }).run)).toBeNull();
    expect(
      await coolingUntil(SUBJECT, store({ SELECT: [[{ until: 'soon' }]] }).run),
    ).toBeNull();
  });
});

describe('countView', () => {
  test('a view counted is admitted, in one statement', async () => {
    const { run, ran, params } = store({ INSERT: [[{ reached: 0 }]] });
    expect(await countView(SUBJECT, ALLOWANCE, run)).toEqual({
      admitted: true,
      reached: false,
    });
    expect(ran).toEqual(['INSERT']);
    expect(params[0]).toEqual([SUBJECT, ALLOWANCE, ALLOWANCE]);
  });

  test('the view that reaches the allowance is admitted, and says so', async () => {
    const { run } = store({ INSERT: [[{ reached: '1' }]] });
    expect(await countView(SUBJECT, ALLOWANCE, run)).toEqual({
      admitted: true,
      reached: true,
    });
  });

  test('a subject waiting out a cooldown is refused and told when it ends', async () => {
    const { run, ran } = store({
      INSERT: [[]],
      SELECT: [[{ until: UNTIL }]],
    });
    expect(await countView(SUBJECT, ALLOWANCE, run)).toEqual({
      admitted: false,
      until: UNTIL,
    });
    expect(ran).toEqual(['INSERT', 'SELECT']);
  });

  test('a cooldown that ended between the count and the read is counted on a second try', async () => {
    const { run, ran } = store({
      INSERT: [[], [{ reached: 0 }]],
      SELECT: [[]],
    });
    expect(await countView(SUBJECT, ALLOWANCE, run)).toEqual({
      admitted: true,
      reached: false,
    });
    expect(ran).toEqual(['INSERT', 'SELECT', 'INSERT']);
  });

  test('a subject twice neither counted nor waiting is let through, and asked no third time', async () => {
    const { run, ran } = store({ INSERT: [[], []], SELECT: [[], []] });
    expect(await countView(SUBJECT, ALLOWANCE, run)).toEqual({
      admitted: true,
      reached: false,
    });
    expect(ran).toEqual(['INSERT', 'SELECT', 'INSERT', 'SELECT']);
  });

  test('a count that cannot be written throws, for the caller to decide', async () => {
    const { run } = store({ INSERT: [new Error('relation missing')] });
    await expect(countView(SUBJECT, ALLOWANCE, run)).rejects.toThrow(
      'relation missing',
    );
  });

  test('a wait that cannot be read throws too', async () => {
    const { run } = store({ INSERT: [[]], SELECT: [new Error('timeout')] });
    await expect(countView(SUBJECT, ALLOWANCE, run)).rejects.toThrow('timeout');
  });
});

describe('createPruner', () => {
  test('prunes at most once in each interval', async () => {
    const { run, ran } = store({ DELETE: [[], []] });
    const prune = createPruner(1000);
    await prune(run, 10_000);
    await prune(run, 10_999);
    expect(ran).toEqual(['DELETE']);
    await prune(run, 11_000);
    expect(ran).toEqual(['DELETE', 'DELETE']);
  });

  test('a prune that fails is said and thrown to nobody, without the statement or its values', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error(
      `Failed query: DELETE FROM page_usage params: ${SUBJECT}`,
    );
    const { run } = store({ DELETE: [failure] });
    await createPruner(1000)(run, 10_000);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SUBJECT);
  });
});
