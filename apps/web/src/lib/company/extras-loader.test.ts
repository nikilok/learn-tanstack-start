import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';

import { QueryClient, QueryObserver } from '@tanstack/react-query';

import { PAGE_KEPT_MS } from '../page-limit/limit';
import type { CompanyExtras } from './extras';
import {
  companyExtrasCache,
  createExtrasLoader,
  EXTRAS_REFUSAL_FRESH_MS,
  type ExtrasPage,
  type ExtrasResponse,
} from './extras-loader';

const KEY = '93f2ab04c1d88e5f67a90b12c3d4e5f6';
const page = (slug: string): ExtrasPage => ({
  slug,
  slugIds: ['hash0000001'],
  companyNumber: '01111111',
});
const EXTRAS: CompanyExtras = {
  licenceNumbers: ['TESTLIC01'],
  website: 'https://acme.example',
};

type Server = {
  /** Tokens the server accepts; minting adds the new one. */
  valid: Set<string>;
  mints: number;
  loads: string[];
  /** Every page the server was asked about, as sent. */
  pages: ExtrasPage[];
  /** When set, the next mint fails with this error instead of issuing. */
  mintError: Error | null;
  /** When false, mints issue no token. */
  issuing: boolean;
  /** When true, every token is refused, fresh ones included. */
  refusing: boolean;
  /** The load, counted from the first as 0, from which every load is over the limit, whatever its token; null for none. */
  limitedFrom: number | null;
};

/** A loader over a fake server that issues `token-1`, `token-2`, … and accepts only tokens in `valid`. */
function boot() {
  const server: Server = {
    valid: new Set(),
    mints: 0,
    loads: [],
    pages: [],
    mintError: null,
    issuing: true,
    refusing: false,
    limitedFrom: null,
  };
  const load = createExtrasLoader(
    async () => {
      if (server.mintError) {
        const error = server.mintError;
        server.mintError = null;
        throw error;
      }
      if (!server.issuing) return null;
      server.mints++;
      const token = `token-${server.mints}`;
      server.valid.add(token);
      return token;
    },
    async (asked, _key, token): Promise<ExtrasResponse> => {
      server.pages.push(asked);
      server.loads.push(token);
      if (
        server.limitedFrom !== null &&
        server.loads.length > server.limitedFrom
      )
        return { status: 'limited' };
      return !server.refusing && server.valid.has(token)
        ? { status: 'ok', extras: EXTRAS }
        : { status: 'denied' };
    },
  );
  return { load, server };
}

describe('createExtrasLoader', () => {
  test('mints on the first load and reuses the token after', async () => {
    const { load, server } = boot();
    expect(await load(page('acme-ltd'), KEY)).toEqual(EXTRAS);
    expect(await load(page('other-ltd'), KEY)).toEqual(EXTRAS);
    expect(server.mints).toBe(1);
    expect(server.loads).toEqual(['token-1', 'token-1']);
  });

  test('asks for the page it was given, company included, on every attempt', async () => {
    const { load, server } = boot();
    await load(page('acme-ltd'), KEY);
    server.valid.clear();
    await load(page('acme-ltd'), KEY);
    expect(server.pages).toEqual([
      page('acme-ltd'),
      page('acme-ltd'),
      page('acme-ltd'),
    ]);
  });

  test('concurrent first loads share one mint', async () => {
    const { load, server } = boot();
    await Promise.all([load(page('a-ltd'), KEY), load(page('b-ltd'), KEY)]);
    expect(server.mints).toBe(1);
  });

  test('a refused token is replaced once and the load retried', async () => {
    const { load, server } = boot();
    await load(page('acme-ltd'), KEY);
    server.valid.clear(); // token-1 has expired
    expect(await load(page('acme-ltd'), KEY)).toEqual(EXTRAS);
    expect(server.mints).toBe(2);
    expect(server.loads).toEqual(['token-1', 'token-1', 'token-2']);
  });

  test('two loads refused with the same token replace it only once', async () => {
    const { load, server } = boot();
    await load(page('acme-ltd'), KEY);
    server.valid.clear();
    await Promise.all([load(page('a-ltd'), KEY), load(page('b-ltd'), KEY)]);
    expect(server.mints).toBe(2);
  });

  test('a second refusal gives up with null', async () => {
    const { load, server } = boot();
    await load(page('acme-ltd'), KEY);
    server.refusing = true;
    expect(await load(page('acme-ltd'), KEY)).toBeNull();
    expect(server.loads).toEqual(['token-1', 'token-1', 'token-2']);
  });

  test('a load over the limit resolves null at once: no fresh token, no second load', async () => {
    const { load, server } = boot();
    server.limitedFrom = 0;
    expect(await load(page('acme-ltd'), KEY)).toBeNull();
    expect(server.mints).toBe(1);
    expect(server.loads).toEqual(['token-1']);
  });

  test('a load over the limit keeps the document its token for the next page', async () => {
    const { load, server } = boot();
    server.limitedFrom = 0;
    await load(page('acme-ltd'), KEY);
    server.limitedFrom = null;
    expect(await load(page('beta-ltd'), KEY)).toEqual(EXTRAS);
    expect(server.mints).toBe(1);
    expect(server.loads).toEqual(['token-1', 'token-1']);
  });

  test('a load refused for its token, then over the limit with the fresh one, resolves null', async () => {
    const { load, server } = boot();
    await load(page('acme-ltd'), KEY);
    server.valid.clear(); // token-1 has expired
    server.limitedFrom = 2;
    expect(await load(page('acme-ltd'), KEY)).toBeNull();
    expect(server.loads).toEqual(['token-1', 'token-1', 'token-2']);
  });

  test('a mint that issues no token resolves null without loading', async () => {
    const { load, server } = boot();
    server.issuing = false;
    expect(await load(page('acme-ltd'), KEY)).toBeNull();
    expect(server.loads).toEqual([]);
  });

  test('a failed mint rejects that load and the next load mints again', async () => {
    const { load, server } = boot();
    server.mintError = new Error('network');
    await expect(load(page('acme-ltd'), KEY)).rejects.toThrow('network');
    expect(await load(page('acme-ltd'), KEY)).toEqual(EXTRAS);
    expect(server.mints).toBe(1);
  });
});

describe('companyExtrasCache', () => {
  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const NONE: CompanyExtras = { licenceNumbers: [], website: null };
  const QUERY_KEY = ['company-extras', 'acme-ltd'];

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /**
   * A document's visits to one company page, its extras shown as the page's hook shows them
   * (`useCompanyExtras`): an observer of the extras query, in a client made as the app makes its
   * own (`router.tsx`). Each ask is answered with the next of `answers` (the last one from then
   * on), and the asks that reach the loader are counted.
   */
  function page(
    answers: (CompanyExtras | null)[],
    cache: object = companyExtrasCache(),
  ) {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { staleTime: 5 * MINUTE, gcTime: 10 * MINUTE },
      },
    });
    let calls = 0;
    /** One visit: the page is opened, its extras settle, and it is left. Resolves what it showed. */
    const visit = async () => {
      const observer = new QueryObserver(queryClient, {
        queryKey: QUERY_KEY,
        queryFn: async () => {
          const answer = answers[Math.min(calls, answers.length - 1)];
          calls += 1;
          return answer;
        },
        ...cache,
        retry: 1,
        refetchOnWindowFocus: false,
      });
      const leave = observer.subscribe(() => {});
      for (let turn = 0; queryClient.isFetching() > 0; turn++) {
        if (turn > 100) throw new Error('the extras never settled');
        await Promise.resolve();
      }
      const shown = queryClient.getQueryData(QUERY_KEY);
      leave();
      return shown;
    };
    return { visit, calls: () => calls };
  }

  test('extras loaded are kept as long as their page: a return within the day asks for nothing', async () => {
    const { visit, calls } = page([EXTRAS]);
    await visit();
    jest.advanceTimersByTime(11 * MINUTE);
    expect(await visit()).toEqual(EXTRAS);
    jest.advanceTimersByTime(23 * HOUR);
    expect(await visit()).toEqual(EXTRAS);
    expect(calls()).toBe(1);
  });

  test('a page with no extras to show is an answer, kept like any other', async () => {
    const { visit, calls } = page([NONE]);
    await visit();
    jest.advanceTimersByTime(12 * HOUR);
    expect(await visit()).toEqual(NONE);
    expect(calls()).toBe(1);
  });

  test('a refusal stands for a while, then a return to the page asks again', async () => {
    const { visit, calls } = page([null]);
    await visit();
    jest.advanceTimersByTime(EXTRAS_REFUSAL_FRESH_MS - MINUTE);
    await visit();
    expect(calls()).toBe(1);
    jest.advanceTimersByTime(2 * MINUTE);
    await visit();
    expect(calls()).toBe(2);
  });

  test('a refusal answered with extras the next time is then kept for the day', async () => {
    const { visit, calls } = page([null, EXTRAS]);
    expect(await visit()).toBeNull();
    jest.advanceTimersByTime(EXTRAS_REFUSAL_FRESH_MS + MINUTE);
    expect(await visit()).toEqual(EXTRAS);
    jest.advanceTimersByTime(12 * HOUR);
    expect(await visit()).toEqual(EXTRAS);
    expect(calls()).toBe(2);
  });

  test('kept fresh for the day instead, a refusal is never asked again in its tab', async () => {
    const { visit, calls } = page([null, EXTRAS], {
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: PAGE_KEPT_MS,
    });
    await visit();
    jest.advanceTimersByTime(23 * HOUR);
    expect(await visit()).toBeNull();
    expect(calls()).toBe(1);
  });

  test('the extras are kept exactly as long as their page', () => {
    expect(companyExtrasCache().gcTime).toBe(PAGE_KEPT_MS);
    expect(EXTRAS_REFUSAL_FRESH_MS).toBeLessThan(PAGE_KEPT_MS);
  });
});
