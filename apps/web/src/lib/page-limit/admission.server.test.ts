import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import type { DocumentMode } from '../session/decide';
import type { HeldSession } from '../session/held';
import { type AdmissionDeps, admitView } from './admission.server';
import type { Allowances, Counted } from './allowance.server';
import {
  deviceSubject,
  networkSubject,
  sessionSubject,
} from './subjects.server';

const DEVICE = '93f2ab04c1d88e5f67a90b12c3d4e5f6';
const OTHER_DEVICE = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';
const SCOPE = '203.0.113.7';
const NETWORK = 'c0ffee00c0ffee00c0ffee00c0ffee00';
const OTHER_NETWORK = 'feedface00feedface00feedface0000';
const DAY_MS = 24 * 60 * 60 * 1000;
const START = 1_800_000_000_000;

/** The counts as the statements keep them, in memory: a view counted until the allowance is reached, then a day's wait. */
function usage() {
  const rows = new Map<string, { views: number; until: number | null }>();
  const clock = { now: START };
  /** When a subject is waiting until, by the store's clock; null when it is not. */
  const waiting = (subject: string): number | null => {
    const until = rows.get(subject)?.until ?? null;
    return until !== null && until > clock.now ? until : null;
  };
  const count = async (
    subject: string,
    allowance: number,
  ): Promise<Counted> => {
    const until = waiting(subject);
    if (until !== null) return { admitted: false, until };
    const row = rows.get(subject);
    const views = row && row.until === null ? row.views + 1 : 1;
    const reached = views >= allowance;
    rows.set(subject, { views, until: reached ? clock.now + DAY_MS : null });
    return { admitted: true, reached };
  };
  const cooling = async (subject: string) => waiting(subject);
  return { rows, clock, count, cooling };
}

type World = {
  mode: DocumentMode | null;
  allowances: Allowances;
  owner: boolean;
  session: HeldSession | null;
  network: string | null;
};

const NONE: Allowances = { session: null, device: null, network: null };

/** The admission's steps over one request, recording which were read. */
function request(store: ReturnType<typeof usage>, world: Partial<World> = {}) {
  const state: World = {
    mode: 'enforce',
    allowances: { ...NONE, session: 3 },
    owner: false,
    session: { device: DEVICE, scope: SCOPE },
    network: NETWORK,
    ...world,
  };
  const read: string[] = [];
  const deps: AdmissionDeps = {
    mode: () => state.mode,
    allowances: () => state.allowances,
    owner: async () => {
      read.push('owner');
      return state.owner;
    },
    session: async () => {
      read.push('session');
      return state.session;
    },
    network: () => state.network,
    count: (subject, allowance) => {
      read.push('count');
      return store.count(subject, allowance);
    },
    cooling: (subject) => {
      read.push('cooling');
      return store.cooling(subject);
    },
  };
  return { deps, read };
}

/** How many views of a subject the store holds; 0 with no row. */
const views = (store: ReturnType<typeof usage>, subject: string) =>
  store.rows.get(subject)?.views ?? 0;

let info: ReturnType<typeof spyOn>;
let errors: ReturnType<typeof spyOn>;

beforeEach(() => {
  info = spyOn(console, 'info').mockImplementation(() => {});
  errors = spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  info.mockRestore();
  errors.mockRestore();
});

/** Every line logged, as text. */
const logged = () =>
  [...info.mock.calls, ...errors.mock.calls].map((call) => call.join(' '));

describe('who is counted', () => {
  test('nothing is read or counted while company pages are served in full', async () => {
    const store = usage();
    const { deps, read } = request(store, { mode: null });
    expect(await admitView('page', deps)).toEqual({ status: 'admitted' });
    expect(read).toEqual([]);
    expect(store.rows.size).toBe(0);
  });

  test('nothing is read or counted with no allowance set', async () => {
    const store = usage();
    const { deps, read } = request(store, { allowances: NONE });
    expect(await admitView('page', deps)).toEqual({ status: 'admitted' });
    expect(read).toEqual([]);
  });

  test('any one allowance set is enough to count', async () => {
    for (const allowances of [
      { ...NONE, session: 3 },
      { ...NONE, device: 3 },
      { ...NONE, network: 3 },
    ]) {
      const store = usage();
      await admitView('page', request(store, { allowances }).deps);
      expect(store.rows.size).toBe(1);
    }
  });

  test('the owner views without a count, session or not', async () => {
    const store = usage();
    const { deps, read } = request(store, { owner: true });
    for (let i = 0; i < 10; i++)
      expect(await admitView('page', deps)).toEqual({ status: 'admitted' });
    expect(read).not.toContain('count');
    expect(store.rows.size).toBe(0);
  });

  test('a request holding no session is let through uncounted', async () => {
    const store = usage();
    const { deps, read } = request(store, { session: null });
    expect(await admitView('page', deps)).toEqual({ status: 'admitted' });
    expect(read).toEqual(['owner', 'session']);
    expect(store.rows.size).toBe(0);
  });
});

describe('a session’s own total', () => {
  test('views up to the allowance are admitted, the next is told when more can be opened', async () => {
    const store = usage();
    const { deps } = request(store);
    for (let i = 0; i < 3; i++)
      expect(await admitView('page', deps)).toEqual({ status: 'admitted' });
    expect(await admitView('page', deps)).toEqual({
      status: 'limited',
      until: START + DAY_MS,
    });
    expect(views(store, sessionSubject('page', NETWORK, DEVICE))).toBe(3);
    expect(store.rows.size).toBe(1);
  });

  test('viewing opens again once the wait has passed', async () => {
    const store = usage();
    const { deps } = request(store);
    for (let i = 0; i < 4; i++) await admitView('page', deps);
    store.clock.now += DAY_MS;
    expect(await admitView('page', deps)).toEqual({ status: 'admitted' });
    expect(views(store, sessionSubject('page', NETWORK, DEVICE))).toBe(1);
  });

  test('it is the session’s own pair: the same device on another network has its own', async () => {
    const store = usage();
    const home = request(store);
    for (let i = 0; i < 4; i++) await admitView('page', home.deps);
    const away = request(store, {
      session: { device: DEVICE, scope: '198.51.100.9' },
      network: OTHER_NETWORK,
    });
    expect(await admitView('page', away.deps)).toEqual({ status: 'admitted' });
    expect((await admitView('page', home.deps)).status).toBe('limited');
  });

  test('another device on the same network has its own', async () => {
    const store = usage();
    const first = request(store);
    for (let i = 0; i < 4; i++) await admitView('page', first.deps);
    const second = request(store, {
      session: { device: OTHER_DEVICE, scope: SCOPE },
    });
    expect(await admitView('page', second.deps)).toEqual({
      status: 'admitted',
    });
  });

  test('a session reissued for the same device and network goes on with the same count', async () => {
    const store = usage();
    await admitView('page', request(store).deps);
    await admitView('page', request(store).deps);
    await admitView('page', request(store).deps);
    expect((await admitView('page', request(store).deps)).status).toBe(
      'limited',
    );
  });

  test('a page’s data and its extras are counted apart', async () => {
    const store = usage();
    const { deps } = request(store);
    for (let i = 0; i < 3; i++) {
      expect((await admitView('page', deps)).status).toBe('admitted');
      expect((await admitView('extras', deps)).status).toBe('admitted');
    }
    expect((await admitView('page', deps)).status).toBe('limited');
    expect((await admitView('extras', deps)).status).toBe('limited');
    expect(views(store, sessionSubject('page', NETWORK, DEVICE))).toBe(3);
    expect(views(store, sessionSubject('extras', NETWORK, DEVICE))).toBe(3);
  });

  test('sessions naming no device share one count on their network', async () => {
    const store = usage();
    const one = request(store, { session: { device: null, scope: SCOPE } });
    const two = request(store, { session: { device: null, scope: SCOPE } });
    await admitView('page', one.deps);
    await admitView('page', two.deps);
    await admitView('page', one.deps);
    expect((await admitView('page', two.deps)).status).toBe('limited');
    expect(views(store, sessionSubject('page', NETWORK, null))).toBe(3);
    // A session naming a device on that network is not among them.
    expect((await admitView('page', request(store).deps)).status).toBe(
      'admitted',
    );
  });

  test('it is left out where the network cannot be coded', async () => {
    const store = usage();
    const { deps, read } = request(store, { network: null });
    for (let i = 0; i < 5; i++)
      expect((await admitView('page', deps)).status).toBe('admitted');
    expect(read).not.toContain('count');
  });
});

describe('a device’s total', () => {
  const allowances = { session: 5, device: 4, network: null };

  test('the views of one device count against it on every network', async () => {
    const store = usage();
    const home = request(store, { allowances });
    const away = request(store, {
      allowances,
      session: { device: DEVICE, scope: '198.51.100.9' },
      network: OTHER_NETWORK,
    });
    await admitView('page', home.deps);
    await admitView('page', home.deps);
    await admitView('page', away.deps);
    expect((await admitView('page', away.deps)).status).toBe('admitted');
    expect(views(store, deviceSubject('page', DEVICE))).toBe(4);
    // Each session has views left of its own: the device's total refuses both.
    expect(await admitView('page', home.deps)).toEqual({
      status: 'limited',
      until: START + DAY_MS,
    });
    expect((await admitView('page', away.deps)).status).toBe('limited');
  });

  test('another device is not counted against it', async () => {
    const store = usage();
    const first = request(store, { allowances });
    for (let i = 0; i < 3; i++) await admitView('page', first.deps);
    const second = request(store, {
      allowances,
      session: { device: OTHER_DEVICE, scope: SCOPE },
    });
    for (let i = 0; i < 3; i++)
      expect((await admitView('page', second.deps)).status).toBe('admitted');
    expect(views(store, deviceSubject('page', DEVICE))).toBe(3);
    expect(views(store, deviceSubject('page', OTHER_DEVICE))).toBe(3);
  });

  test('a session naming no device has none', async () => {
    const store = usage();
    const { deps } = request(store, {
      allowances: { ...NONE, device: 2 },
      session: { device: null, scope: SCOPE },
    });
    for (let i = 0; i < 5; i++)
      expect((await admitView('page', deps)).status).toBe('admitted');
    expect(store.rows.size).toBe(0);
  });

  test('a view refused on the session’s own total never counts against its device', async () => {
    const store = usage();
    const { deps } = request(store, {
      allowances: { session: 2, device: 100, network: null },
    });
    await admitView('page', deps);
    await admitView('page', deps);
    for (let i = 0; i < 20; i++)
      expect((await admitView('page', deps)).status).toBe('limited');
    expect(views(store, deviceSubject('page', DEVICE))).toBe(2);
  });
});

describe('a network’s total', () => {
  const allowances = { session: 3, device: null, network: 4 };

  test('the views of every device on a network count against it', async () => {
    const store = usage();
    const first = request(store, { allowances });
    const second = request(store, {
      allowances,
      session: { device: OTHER_DEVICE, scope: SCOPE },
    });
    await admitView('page', first.deps);
    await admitView('page', first.deps);
    await admitView('page', second.deps);
    expect((await admitView('page', second.deps)).status).toBe('admitted');
    expect(views(store, networkSubject('page', NETWORK))).toBe(4);
    // Each session has views left of its own: the network's total refuses both.
    expect((await admitView('page', first.deps)).status).toBe('limited');
    expect((await admitView('page', second.deps)).status).toBe('limited');
  });

  test('a view refused on a narrower total never counts against it', async () => {
    const store = usage();
    const { deps } = request(store, {
      allowances: { session: 2, device: 50, network: 100 },
    });
    await admitView('page', deps);
    await admitView('page', deps);
    for (let i = 0; i < 20; i++)
      expect((await admitView('page', deps)).status).toBe('limited');
    expect(views(store, networkSubject('page', NETWORK))).toBe(2);
    const onDevice = request(store, {
      allowances: { session: 50, device: 2, network: 100 },
      session: { device: OTHER_DEVICE, scope: SCOPE },
    });
    await admitView('page', onDevice.deps);
    await admitView('page', onDevice.deps);
    for (let i = 0; i < 20; i++)
      expect((await admitView('page', onDevice.deps)).status).toBe('limited');
    expect(views(store, networkSubject('page', NETWORK))).toBe(4);
  });

  test('the network alone is counted where only its allowance is set', async () => {
    const store = usage();
    const { deps } = request(store, {
      allowances: { ...NONE, network: 2 },
    });
    await admitView('page', deps);
    await admitView('page', deps);
    expect((await admitView('page', deps)).status).toBe('limited');
    expect([...store.rows.keys()]).toEqual([networkSubject('page', NETWORK)]);
  });

  test('it is left out where the network cannot be coded, and the device still counted', async () => {
    const store = usage();
    const { deps } = request(store, {
      allowances: { session: 3, device: 3, network: 4 },
      network: null,
    });
    for (let i = 0; i < 3; i++) await admitView('page', deps);
    expect((await admitView('page', deps)).status).toBe('limited');
    expect([...store.rows.keys()]).toEqual([deviceSubject('page', DEVICE)]);
  });
});

describe('the totals in turn', () => {
  test('are counted narrowest first: the session’s own, its device’s, its network’s', async () => {
    const store = usage();
    const order: string[] = [];
    const { deps } = request(store, {
      allowances: { session: 9, device: 9, network: 9 },
    });
    const count = deps.count;
    deps.count = (subject, allowance) => {
      order.push(subject);
      return count(subject, allowance);
    };
    await admitView('page', deps);
    expect(order).toEqual([
      sessionSubject('page', NETWORK, DEVICE),
      deviceSubject('page', DEVICE),
      networkSubject('page', NETWORK),
    ]);
  });
});

describe('the wait a refused view is told', () => {
  const allowances = { session: 2, device: null, network: 3 };

  /** One device used up its own allowance at +1s; another brought the network to its allowance at +5s. */
  async function bothWaiting() {
    const store = usage();
    const first = request(store, { allowances });
    const second = request(store, {
      allowances,
      session: { device: OTHER_DEVICE, scope: SCOPE },
    });
    await admitView('page', first.deps);
    store.clock.now = START + 1000;
    await admitView('page', first.deps);
    store.clock.now = START + 5000;
    await admitView('page', second.deps);
    store.clock.now = START + 6000;
    return { store, first, second };
  }

  test('is the refusing total’s own where no other is waiting', async () => {
    const store = usage();
    const { deps } = request(store, { allowances });
    await admitView('page', deps);
    store.clock.now = START + 1000;
    await admitView('page', deps);
    store.clock.now = START + 2000;
    expect(await admitView('page', deps)).toEqual({
      status: 'limited',
      until: START + 1000 + DAY_MS,
    });
  });

  test('is a wider total’s where that one waits longer', async () => {
    const { first } = await bothWaiting();
    // Refused on its own total, which opens at +1s: the network's opens at +5s.
    expect(await admitView('page', first.deps)).toEqual({
      status: 'limited',
      until: START + 5000 + DAY_MS,
    });
  });

  test('is the refusing total’s own where a wider one opens sooner', async () => {
    const store = usage();
    const wide = { session: 3, device: null, network: 2 };
    const other = request(store, {
      allowances: wide,
      session: { device: OTHER_DEVICE, scope: SCOPE },
    });
    // Another device brings the network to its allowance at the start.
    await admitView('page', other.deps);
    await admitView('page', other.deps);
    const first = request(store, { allowances: wide });
    // Refused by the network three times a second later, each counted on its own total.
    store.clock.now = START + 1000;
    for (let i = 0; i < 3; i++) await admitView('page', first.deps);
    store.clock.now = START + 2000;
    expect(await admitView('page', first.deps)).toEqual({
      status: 'limited',
      until: START + 1000 + DAY_MS,
    });
  });

  test('is a narrower total’s where the refused view brought that one to its allowance', async () => {
    const { store, second } = await bothWaiting();
    // The second device's own count reaches its allowance at +6s as the network refuses it.
    expect(await admitView('page', second.deps)).toEqual({
      status: 'limited',
      until: START + 6000 + DAY_MS,
    });
    expect(views(store, sessionSubject('page', NETWORK, OTHER_DEVICE))).toBe(2);
    expect(views(store, networkSubject('page', NETWORK))).toBe(3);
  });

  test('is a narrower total’s where another request of the session brought that one to its allowance meanwhile', async () => {
    const store = usage();
    const wide = { session: 2, device: null, network: 2 };
    const other = request(store, {
      allowances: wide,
      session: { device: OTHER_DEVICE, scope: SCOPE },
    });
    // Another device brings the network to its allowance at the start.
    await admitView('page', other.deps);
    await admitView('page', other.deps);
    // One request of the session is counted on its own total a second later, and held before its network's.
    store.clock.now = START + 1000;
    const held = request(store, { allowances: wide });
    let reach = () => {};
    const reached = new Promise<void>((resolve) => {
      reach = resolve;
    });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const count = held.deps.count;
    held.deps.count = async (subject, allowance) => {
      if (subject === networkSubject('page', NETWORK)) {
        reach();
        await released;
      }
      return count(subject, allowance);
    };
    const first = admitView('page', held.deps);
    await reached;
    // Meanwhile a second request of the same session brings the session's own total to its allowance.
    store.clock.now = START + 2000;
    expect(
      await admitView('page', request(store, { allowances: wide }).deps),
    ).toEqual({ status: 'limited', until: START + 2000 + DAY_MS });
    // The held request counted the session's total before that, short of its allowance: it is told the same wait.
    release();
    expect(await first).toEqual({
      status: 'limited',
      until: START + 2000 + DAY_MS,
    });
    expect(views(store, sessionSubject('page', NETWORK, DEVICE))).toBe(2);
  });

  test('is the refusing total’s own where another’s cannot be read, which is said', async () => {
    const { first } = await bothWaiting();
    first.deps.cooling = async () => {
      throw new Error(`Failed query: SELECT params: ${DEVICE}`);
    };
    expect(await admitView('page', first.deps)).toEqual({
      status: 'limited',
      until: START + 1000 + DAY_MS,
    });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(logged().join('\n')).not.toContain(DEVICE);
  });

  test('reads no wait for a view that is admitted', async () => {
    const store = usage();
    const { deps, read } = request(store, {
      allowances: { session: 9, device: 9, network: 9 },
    });
    await admitView('page', deps);
    expect(read).toEqual(['owner', 'session', 'count', 'count', 'count']);
  });
});

describe('observe', () => {
  test('counts and says what it would refuse, and refuses nothing', async () => {
    const store = usage();
    const { deps, read } = request(store, { mode: 'observe' });
    for (let i = 0; i < 6; i++)
      expect(await admitView('page', deps)).toEqual({ status: 'admitted' });
    expect(views(store, sessionSubject('page', NETWORK, DEVICE))).toBe(3);
    expect(logged()).toEqual([
      '[views] page: allowance reached (session)',
      '[views] page: limited (session) (not enforced)',
      '[views] page: limited (session) (not enforced)',
      '[views] page: limited (session) (not enforced)',
    ]);
    expect(read).not.toContain('cooling');
  });

  test('a view it would refuse goes no further, as one refused goes none', async () => {
    const store = usage();
    const { deps } = request(store, {
      mode: 'observe',
      allowances: { session: 2, device: null, network: 100 },
    });
    for (let i = 0; i < 10; i++) await admitView('page', deps);
    expect(views(store, networkSubject('page', NETWORK))).toBe(2);
  });
});

describe('what is logged', () => {
  test('reaching an allowance is said once, and each refusal after it, by total and never by subject', async () => {
    const store = usage();
    const allowances = { session: 2, device: null, network: 3 };
    const { deps } = request(store, { allowances });
    for (let i = 0; i < 3; i++) await admitView('extras', deps);
    const other = request(store, {
      allowances,
      session: { device: OTHER_DEVICE, scope: SCOPE },
    });
    await admitView('extras', other.deps);
    await admitView('extras', other.deps);
    expect(logged()).toEqual([
      '[views] extras: allowance reached (session)',
      '[views] extras: limited (session)',
      '[views] extras: allowance reached (network)',
      // The second device's own count is written before its network refuses.
      '[views] extras: allowance reached (session)',
      '[views] extras: limited (network)',
    ]);
    const lines = logged().join('\n');
    for (const secret of [DEVICE, OTHER_DEVICE, NETWORK, SCOPE])
      expect(lines).not.toContain(secret);
  });
});

describe('a count that cannot be written', () => {
  test('is said and the view let through, the next total still counted', async () => {
    const store = usage();
    const { deps } = request(store, {
      allowances: { session: 3, device: null, network: 5 },
    });
    const count = deps.count;
    deps.count = async (subject, allowance) => {
      if (subject === sessionSubject('page', NETWORK, DEVICE))
        throw new Error(
          `Failed query: INSERT INTO page_usage params: ${DEVICE}`,
        );
      return count(subject, allowance);
    };
    expect(await admitView('page', deps)).toEqual({ status: 'admitted' });
    expect(views(store, networkSubject('page', NETWORK))).toBe(1);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(logged().join('\n')).not.toContain(DEVICE);
  });

  test('never refuses a view, however often it fails', async () => {
    const store = usage();
    const { deps } = request(store, {
      allowances: { session: 3, device: 3, network: 3 },
    });
    deps.count = async () => {
      throw new Error('unreachable');
    };
    for (let i = 0; i < 10; i++)
      expect(await admitView('page', deps)).toEqual({ status: 'admitted' });
  });
});
