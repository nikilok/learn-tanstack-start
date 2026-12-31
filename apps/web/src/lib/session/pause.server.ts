// Pauses in issuing sessions, kept in `session_pauses` (@ss/db); the statements here are its only
// readers and writers. How long one lasts is applied as it is read, so a changed length applies to
// those still running.

import { createHmac } from 'node:crypto';

import { type SQL, sql } from 'drizzle-orm';

import { type Run, statementFailure } from '../ask/allowance.server';
import { deployment } from '../ask/subjects.server';
import { READ_TIMEOUT_MS, readWithin } from '../device/suspended';

/** The environment a pause reads: its length, and the deployment it belongs to. */
type Env = Record<string, string | undefined>;

/** A pause's length as set (`SESSION_PAUSE_HOURS`): a whole number of hours from one up; null, for no pauses, when unset or anything else. */
export function pauseHours(value: string | undefined): number | null {
  return value !== undefined && /^[1-9]\d{0,3}$/.test(value)
    ? Number(value)
    : null;
}

/**
 * The code a pause is kept under: its deployment, then a keyed hash, so what it is made from is
 * never kept, and neither a preview nor a local run begins or ends one of production's.
 */
export function pauseCode(
  scope: string,
  secret: string,
  env: Env = process.env,
): string {
  const from = deployment(env);
  const hash = createHmac('sha256', secret)
    .update(`session-pause|${from}|${scope}`)
    .digest('hex')
    .slice(0, 32);
  return `${from}:${hash}`;
}

/** Begins a pause, or begins it again. */
export function beginStatement(code: string): SQL {
  return sql`
    INSERT INTO session_pauses (code, begun_at)
    VALUES (${code}, now())
    ON CONFLICT (code) DO UPDATE SET begun_at = now()
  `;
}

/** Deletes the pauses of one deployment that are over. */
export function pruneStatement(from: string, hours: number): SQL {
  return sql`
    DELETE FROM session_pauses
    WHERE split_part(code, ':', 1) = ${from}
      AND begun_at <= now() - make_interval(hours => ${hours}::int)
  `;
}

/** One row while a pause holds; none when there is none, or it is over. */
export function pausedStatement(code: string, hours: number): SQL {
  return sql`
    SELECT 1 AS paused FROM session_pauses
    WHERE code = ${code}
      AND begun_at > now() - make_interval(hours => ${hours}::int)
  `;
}

/** The pauses as the session endpoint begins and reads them. */
export type SessionPauses = {
  /** Begins a pause, or begins it again, then deletes those that are over. Never throws. */
  begin: (scope: string, secret: string) => Promise<void>;
  /** Whether a pause holds: false when that cannot be read. Never throws. */
  paused: (scope: string, secret: string) => Promise<boolean>;
};

/**
 * The pauses kept in the store `run` reaches, or null when no length is set, when nothing is read
 * or written. A read that fails, or takes longer than `timeoutMs`, finds no pause. A write that
 * takes longer is not waited for, and may still begin one.
 */
export function sessionPauses(
  run: Run,
  env: Env = process.env,
  timeoutMs = READ_TIMEOUT_MS,
): SessionPauses | null {
  const hours = pauseHours(env.SESSION_PAUSE_HOURS);
  if (hours === null) return null;
  /** What the store answers; null, said with `failure`, when it fails or takes too long. */
  const ask = async (statement: SQL, failure: string) => {
    try {
      return await readWithin(() => run(statement), timeoutMs);
    } catch (error) {
      console.error(`[session] ${failure}:`, statementFailure(error));
      return null;
    }
  };
  return {
    begin: async (scope, secret) => {
      const begun = await ask(
        beginStatement(pauseCode(scope, secret, env)),
        'pause may not have been written',
      );
      // Apart from the beginning, so that it can neither hold one up nor undo one.
      if (begun)
        await ask(
          pruneStatement(deployment(env), hours),
          'pauses that are over may not have been deleted',
        );
    },
    paused: async (scope, secret) => {
      const found = await ask(
        pausedStatement(pauseCode(scope, secret, env), hours),
        'pause could not be read',
      );
      return found !== null && found.rows.length > 0;
    },
  };
}
