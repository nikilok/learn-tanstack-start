import { describe, expect, test } from 'bun:test';

import { SESSION_COOKIE } from './calls';
import { heldSession } from './held';
import { issueSession } from './token';

const SECRET = 'held-session-test-secret';
const DEVICE = '93f2ab04c1d88e5f67a90b12c3d4e5f6';
const ADDRESS = '203.0.113.7';
const NOW = 1_800_000_000_000;

/** A request from `address` carrying `value` as its session cookie. */
function from(address: string | null, value?: string): Headers {
  const headers = new Headers();
  if (address !== null) headers.set('x-real-ip', address);
  if (value !== undefined)
    headers.set('cookie', `theme=dark; ${SESSION_COOKIE}=${value}; other=1`);
  return headers;
}

/** A session value issued at NOW for an address scope. */
async function issued(
  options: {
    scope?: string;
    standing?: 'person' | 'unverified';
    device?: string | null;
    ttlSeconds?: number;
  } = {},
): Promise<string> {
  const { value } = await issueSession({
    scope: options.scope ?? ADDRESS,
    standing: options.standing ?? 'person',
    secret: SECRET,
    device: 'device' in options ? options.device : DEVICE,
    now: NOW,
    ttlSeconds: options.ttlSeconds,
  });
  return value;
}

const read = (headers: Headers, now = NOW + 1000) =>
  heldSession(headers, { secret: SECRET, now });

describe('heldSession', () => {
  test('a person’s session held from the address it was issued to: its device and scope', async () => {
    expect(await read(from(ADDRESS, await issued()))).toEqual({
      device: DEVICE,
      scope: ADDRESS,
    });
  });

  test('a session naming no device is held with none', async () => {
    expect(await read(from(ADDRESS, await issued({ device: null })))).toEqual({
      device: null,
      scope: ADDRESS,
    });
  });

  test('an IPv6 session is held from anywhere in its /64', async () => {
    const scope = '2001:0db8:0000:0001::/64';
    const value = await issued({ scope });
    expect(await read(from('2001:db8:0:1::abcd', value))).toEqual({
      device: DEVICE,
      scope,
    });
    expect(await read(from('2001:db8:0:2::abcd', value))).toBeNull();
  });

  test('no session, or one that does not read, is none', async () => {
    expect(await read(from(ADDRESS))).toBeNull();
    expect(await read(from(ADDRESS, 'not-a-session'))).toBeNull();
  });

  test('a session presented from another address is none', async () => {
    expect(await read(from('203.0.113.8', await issued()))).toBeNull();
  });

  test('a session that has run out is none', async () => {
    const value = await issued({ ttlSeconds: 60 });
    expect(await read(from(ADDRESS, value), NOW + 59_000)).not.toBeNull();
    expect(await read(from(ADDRESS, value), NOW + 60_000)).toBeNull();
  });

  test('an unverified session is none: the edge treats it as no session', async () => {
    expect(
      await read(from(ADDRESS, await issued({ standing: 'unverified' }))),
    ).toBeNull();
  });

  test('a session signed with another secret is none', async () => {
    expect(
      await heldSession(from(ADDRESS, await issued()), {
        secret: 'another-secret',
        now: NOW + 1000,
      }),
    ).toBeNull();
  });

  test('with no address or no secret nothing is read', async () => {
    const value = await issued();
    expect(await read(from(null, value))).toBeNull();
    expect(
      await heldSession(from(ADDRESS, value), {
        secret: undefined,
        now: NOW + 1000,
      }),
    ).toBeNull();
  });
});
