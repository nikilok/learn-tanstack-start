// The company page views one subject may make in a window, and the cooldown
// that follows once they are used up. The count lives in `page_usage`
// (@ss/db), a row a subject; the statements here are its only readers and
// writers.

import { type SQL, sql } from 'drizzle-orm';

import { type Run, statementFailure } from '../ask/allowance.server';
import { VIEW_WINDOW_SECONDS } from './limit';

/** An allowance as set: a whole number of views from one up; null when unset or anything else. */
export function viewAllowance(value: string | undefined): number | null {
  return value !== undefined && /^[1-9]\d{0,8}$/.test(value)
    ? Number(value)
    : null;
}

/** The views a session, a device and a network may each make in a window before a cooldown; null where none is set. */
export type Allowances = {
  session: number | null;
  device: number | null;
  network: number | null;
};

/** The three allowances as set (`PAGE_DAILY_VIEWS`, `PAGE_DAILY_VIEWS_DEVICE`, `PAGE_DAILY_VIEWS_NETWORK`), each read as `viewAllowance` reads one. */
export function viewAllowances(
  env: Record<string, string | undefined> = process.env,
): Allowances {
  return {
    session: viewAllowance(env.PAGE_DAILY_VIEWS),
    device: viewAllowance(env.PAGE_DAILY_VIEWS_DEVICE),
    network: viewAllowance(env.PAGE_DAILY_VIEWS_NETWORK),
  };
}

// How long a window and a cooldown each run: a constant of the code, so it is spliced, not bound.
const SPAN = sql.raw(`interval '${VIEW_WINDOW_SECONDS} seconds'`);

// A row whose window or cooldown is over: its count starts again.
const SPENT = sql`(u.cooldown_until IS NOT NULL OR u.window_started_at <= now() - ${SPAN})`;

// What a row's count becomes when one more view is counted.
const NEXT = sql`(CASE WHEN ${SPENT} THEN 1 ELSE u.views + 1 END)`;

/**
 * Counts one view against a subject's allowance, unless the subject is
 * waiting out a cooldown. One statement decides and writes, so views sent
 * together cannot each pass a check the other has not yet written.
 *
 * A row comes back for a view counted, with `reached` 1 where it brought the
 * count to the allowance, which starts the cooldown. No row comes back for a
 * subject already waiting.
 */
export function countStatement(subject: string, allowance: number): SQL {
  return sql`
    INSERT INTO page_usage AS u (subject, window_started_at, views, cooldown_until)
    VALUES (
      ${subject}, now(), 1,
      CASE WHEN 1 >= ${allowance}::int THEN now() + ${SPAN} END
    )
    ON CONFLICT (subject) DO UPDATE SET
      window_started_at = CASE WHEN ${SPENT} THEN now() ELSE u.window_started_at END,
      views = ${NEXT},
      cooldown_until = CASE WHEN ${NEXT} >= ${allowance}::int THEN now() + ${SPAN} END
    WHERE u.cooldown_until IS NULL OR u.cooldown_until <= now()
    RETURNING (u.cooldown_until IS NOT NULL)::int AS reached
  `;
}

/** When a waiting subject may view again, in epoch milliseconds; no row when it is not waiting. */
export function coolingStatement(subject: string): SQL {
  return sql`
    SELECT (extract(epoch FROM cooldown_until) * 1000)::bigint AS until
    FROM page_usage
    WHERE subject = ${subject} AND cooldown_until > now()
  `;
}

/** Deletes every row whose window and cooldown have both passed: a subject with no row starts afresh, as one whose row is spent does. */
export function pruneStatement(): SQL {
  return sql`
    DELETE FROM page_usage
    WHERE cooldown_until <= now()
       OR (cooldown_until IS NULL AND window_started_at <= now() - ${SPAN})
  `;
}

/** When a subject waiting out a cooldown may view again (epoch milliseconds); null when it is not waiting. */
export async function coolingUntil(
  subject: string,
  run: Run,
): Promise<number | null> {
  const [row] = (await run(coolingStatement(subject))).rows as {
    until?: unknown;
  }[];
  const until = Number(row?.until);
  return row && Number.isFinite(until) ? until : null;
}

/** What counting a view came to: counted, and whether it brought the count to the allowance; or the time the subject may view again. */
export type Counted =
  | { admitted: true; reached: boolean }
  | { admitted: false; until: number };

/**
 * Counts one view against a subject's allowance, or says when the subject
 * may view again. A subject found waiting is asked once more, as its
 * cooldown may have ended in between; one that is then neither counted nor
 * waiting is let through. Throws when the count cannot be read or written.
 */
export async function countView(
  subject: string,
  allowance: number,
  run: Run,
): Promise<Counted> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const [row] = (await run(countStatement(subject, allowance))).rows as {
      reached?: unknown;
    }[];
    if (row) return { admitted: true, reached: Number(row.reached) === 1 };
    const until = await coolingUntil(subject, run);
    if (until !== null) return { admitted: false, until };
  }
  return { admitted: true, reached: false };
}

/** How long one instance leaves between prunes. */
const PRUNE_EVERY_MS = 10 * 60 * 1000;

/** A prune of the spent rows that runs at most once every `everyMs` and never throws, as nothing waits on it. */
export function createPruner(everyMs = PRUNE_EVERY_MS) {
  let last: number | null = null;
  return async (run: Run, now = Date.now()): Promise<void> => {
    if (last !== null && now - last < everyMs) return;
    last = now;
    try {
      await run(pruneStatement());
    } catch (error) {
      console.error(
        '[views] usage could not be pruned:',
        statementFailure(error),
      );
    }
  };
}

/** This instance's prune. */
export const pruneViews = createPruner();
