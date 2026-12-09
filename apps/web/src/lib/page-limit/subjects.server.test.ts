import { describe, expect, test } from 'bun:test';

import { networkKey } from '../ask/subjects.server';
import { DEVICE_KEY_RE } from '../device/key';
import {
  deviceSubject,
  networkCode,
  networkSubject,
  sessionSubject,
} from './subjects.server';

const DEVICE = '93f2ab04c1d88e5f67a90b12c3d4e5f6';
const SCOPE = '203.0.113.7';
const PRODUCTION = { VERCEL_ENV: 'production', ENGAGE_TOKEN_SECRET: 'secret' };
const LOCAL = { ENGAGE_TOKEN_SECRET: 'secret' };

describe('networkCode', () => {
  test('a fixed code for one scope, deployment and secret, never the address', () => {
    const code = networkCode(SCOPE, PRODUCTION);
    expect(code).toMatch(/^[0-9a-f]{32}$/);
    expect(networkCode(SCOPE, PRODUCTION)).toBe(code);
    expect(code).not.toContain(SCOPE);
  });

  test('another scope, deployment or secret gives another code', () => {
    const code = networkCode(SCOPE, PRODUCTION);
    expect(networkCode('203.0.113.8', PRODUCTION)).not.toBe(code);
    expect(networkCode(SCOPE, LOCAL)).not.toBe(code);
    expect(
      networkCode(SCOPE, { ...PRODUCTION, ENGAGE_TOKEN_SECRET: 'other' }),
    ).not.toBe(code);
  });

  test('none without a secret to key it with', () => {
    expect(networkCode(SCOPE, { VERCEL_ENV: 'production' })).toBeNull();
    expect(
      networkCode(SCOPE, { VERCEL_ENV: 'production', ENGAGE_TOKEN_SECRET: '' }),
    ).toBeNull();
  });

  test('is not the code the ask counts the same network under', () => {
    const asked = networkKey(new Headers({ 'x-real-ip': SCOPE }), PRODUCTION);
    expect(asked).toMatch(/^net:[0-9a-f]{32}$/);
    expect(networkCode(SCOPE, PRODUCTION)).not.toBe(asked?.slice(4));
  });
});

describe('the subjects', () => {
  const code = networkCode(SCOPE, PRODUCTION) as string;

  test('name the deployment, the kind of view and whose count it is', () => {
    expect(sessionSubject('page', code, DEVICE, PRODUCTION)).toBe(
      `production:page:session:${code}:${DEVICE}`,
    );
    expect(deviceSubject('page', DEVICE, PRODUCTION)).toBe(
      `production:page:device:${DEVICE}`,
    );
    expect(networkSubject('extras', code, PRODUCTION)).toBe(
      `production:extras:net:${code}`,
    );
  });

  test('a session naming no device is its network’s, with none named', () => {
    expect(sessionSubject('page', code, null, PRODUCTION)).toBe(
      `production:page:session:${code}:-`,
    );
  });

  test('a session’s own subject turns on both its network and its device', () => {
    const other = networkCode('203.0.113.8', PRODUCTION) as string;
    const own = sessionSubject('page', code, DEVICE, PRODUCTION);
    expect(sessionSubject('page', other, DEVICE, PRODUCTION)).not.toBe(own);
    expect(
      sessionSubject('page', code, DEVICE.replace('9', 'a'), PRODUCTION),
    ).not.toBe(own);
    expect(sessionSubject('page', code, null, PRODUCTION)).not.toBe(own);
  });

  test('a run with no deployment named is local, apart from production', () => {
    expect(deviceSubject('page', DEVICE, LOCAL)).toBe(
      `local:page:device:${DEVICE}`,
    );
    expect(deviceSubject('page', DEVICE, { VERCEL_ENV: 'preview' })).toBe(
      `preview:page:device:${DEVICE}`,
    );
  });

  test('no two of them share a row: by kind, by whose count, by deployment', () => {
    const all = (['page', 'extras'] as const).flatMap((kind) =>
      [PRODUCTION, LOCAL].flatMap((env) => [
        sessionSubject(kind, code, DEVICE, env),
        sessionSubject(kind, code, null, env),
        deviceSubject(kind, DEVICE, env),
        // A device key in a network's place still lands on another row.
        networkSubject(kind, DEVICE, env),
        networkSubject(kind, code, env),
      ]),
    );
    expect(new Set(all).size).toBe(all.length);
  });

  test('none is a bare device key', () => {
    for (const subject of [
      sessionSubject('page', code, DEVICE, PRODUCTION),
      deviceSubject('page', DEVICE, PRODUCTION),
      networkSubject('page', code, PRODUCTION),
    ])
      expect(DEVICE_KEY_RE.test(subject)).toBe(false);
  });
});
