// What a session's views are counted under: the session's own pair, the
// network it is bound to and the device it names; that device on any
// network; that network for any device. Each is a row of `page_usage`
// (lib/page-limit/allowance.server), keyed by the deployment and the kind of
// view as well, so neither a local run and production nor a page's data and
// its extras share a count.

import { createHmac } from 'node:crypto';

import { deployment } from '../ask/subjects.server';

/** What a view reads: a company page's data, or its extras. */
export type ViewKind = 'page' | 'extras';

/** The environment the subjects read: `VERCEL_ENV` for the deployment, `ENGAGE_TOKEN_SECRET` to key a network's code. */
type Env = Record<string, string | undefined>;

/**
 * The code a network's views are counted under: a keyed hash of the part of
 * the address a session is bound to (lib/session/address) and the
 * deployment, so the address itself is never kept. Null with no secret to
 * key it with.
 */
export function networkCode(
  scope: string,
  env: Env = process.env,
): string | null {
  const secret = env.ENGAGE_TOKEN_SECRET;
  if (!secret) return null;
  return createHmac('sha256', secret)
    .update(`page-usage|${deployment(env)}|${scope}`)
    .digest('hex')
    .slice(0, 32);
}

/** The subject a session's own views of one kind are counted under: its network and the device it names, `-` for a session naming none. */
export function sessionSubject(
  kind: ViewKind,
  network: string,
  device: string | null,
  env: Env = process.env,
): string {
  return `${deployment(env)}:${kind}:session:${network}:${device ?? '-'}`;
}

/** The subject a device's views of one kind are counted under, whichever network it is on. */
export function deviceSubject(
  kind: ViewKind,
  device: string,
  env: Env = process.env,
): string {
  return `${deployment(env)}:${kind}:device:${device}`;
}

/** The subject a network's views of one kind are counted under, whichever device made them. */
export function networkSubject(
  kind: ViewKind,
  network: string,
  env: Env = process.env,
): string {
  return `${deployment(env)}:${kind}:net:${network}`;
}
