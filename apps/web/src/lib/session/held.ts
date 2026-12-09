import { addressScope, clientAddress } from './address';
import { SESSION_COOKIE } from './calls';
import { cookieValue, readSession, sessionSecret } from './token';

/** The session a request holds: the device it names, null for none, and the address scope it is bound to. */
export type HeldSession = { device: string | null; scope: string };

/**
 * The session a request holds for the address it comes from, as the edge reads one (`decide.ts`):
 * a person's, with time to run. Null for anything else, and where there is no address or no secret
 * to read one with. Never throws.
 */
export async function heldSession(
  headers: Headers,
  options: { secret?: string; now?: number } = {},
): Promise<HeldSession | null> {
  const secret = 'secret' in options ? options.secret : sessionSecret();
  const address = clientAddress(headers);
  const scope = address === null ? null : addressScope(address);
  if (scope === null || !secret) return null;
  const session = await readSession(cookieValue(headers, SESSION_COOKIE), {
    scope,
    secret,
    now: options.now,
  });
  return session.status === 'valid' && session.standing === 'person'
    ? { device: session.device, scope }
    : null;
}
