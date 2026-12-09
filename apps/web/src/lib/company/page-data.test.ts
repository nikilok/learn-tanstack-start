import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  spyOn,
  test,
} from 'bun:test';

import { QueryClient } from '@tanstack/react-query';

import {
  PAGE_KEPT_MS,
  PageLimitError,
  VIEW_WINDOW_SECONDS,
} from '../page-limit/limit';
import {
  answerPage,
  type CompanyPage,
  companyPageCache,
  companyPageStaleTime,
  loadPage,
  PageDataRefusedError,
  pageOf,
  type PageFreshness,
  type PageReads,
} from './page-data';
import { PROFILE_UNAVAILABLE, profileStaleTime } from './profile-lookup';

const SLUG = 'acme-ltd';
const found = { kind: 'found' as const, nameSlug: SLUG };
const profile = { kind: 'found' as const, company_number: '01234567' };
const timeline = { companyNumber: '01234567', events: [] };

describe('companyPageStaleTime', () => {
  test('a complete page holds while it stays cached', () => {
    expect(
      companyPageStaleTime({ company: found, profile, timeline }, SLUG),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  test('a page with no Companies House record holds too: there is no timeline to wait for', () => {
    expect(
      companyPageStaleTime(
        { company: found, profile: null, timeline: null },
        SLUG,
      ),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  test('a miss, a rename, another spelling and nothing cached are stale at once', () => {
    const misses: (PageFreshness | undefined)[] = [
      { company: null, profile: null, timeline: null },
      {
        company: { kind: 'moved', nameSlug: 'acme-limited' },
        profile: null,
        timeline: null,
      },
      undefined,
    ];
    for (const page of misses) expect(companyPageStaleTime(page, SLUG)).toBe(0);
    expect(
      companyPageStaleTime({ company: found, profile, timeline }, 'Acme-Ltd'),
    ).toBe(0);
  });

  test('a Companies House outage is retried at the pace a failed profile is', () => {
    expect(
      companyPageStaleTime(
        { company: found, profile: PROFILE_UNAVAILABLE, timeline: null },
        SLUG,
      ),
    ).toBe(profileStaleTime(PROFILE_UNAVAILABLE));
  });

  test('a mapped company whose timeline did not load is stale at once', () => {
    expect(
      companyPageStaleTime({ company: found, profile, timeline: null }, SLUG),
    ).toBe(0);
  });
});

describe('loadPage', () => {
  let failed: ReturnType<typeof spyOn>;
  beforeEach(() => {
    failed = spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => failed.mockRestore());

  /** Reads answering with `company` and recording which were asked, each overridable. */
  function reads(
    company: Awaited<ReturnType<PageReads['company']>>,
    over: Partial<PageReads> = {},
  ) {
    const asked: string[] = [];
    const all: PageReads = {
      company: async (slug) => {
        asked.push(`company:${slug}`);
        return company;
      },
      profile: async (name) => {
        asked.push(`profile:${name}`);
        return {
          ...profile,
          company_status: 'active',
          type: 'ltd',
          date_of_creation: '2000-01-01',
          registered_office_address: {},
          accounts: undefined,
          company_name: 'ACME LTD',
          previousNames: [],
          sicDescriptions: [],
        };
      },
      timeline: async (number) => {
        asked.push(`timeline:${number}`);
        return timeline;
      },
      ...over,
    };
    return { asked, all };
  }

  const acme = {
    kind: 'found' as const,
    nameSlug: SLUG,
    licences: [{ organisationName: 'ACME LTD' }],
    extras: {},
  } as unknown as NonNullable<CompanyPage['company']>;

  test("a company's own slug reads its profile, then its timeline", async () => {
    const { asked, all } = reads(acme);
    const page = await loadPage(SLUG, all);
    expect(asked).toEqual([
      `company:${SLUG}`,
      'profile:ACME LTD',
      'timeline:01234567',
    ]);
    expect(page.timeline).toEqual(timeline);
  });

  test('another spelling, a rename and a miss stop at the slug lookup: their pages only redirect or 404', async () => {
    for (const [slug, company] of [
      ['Acme-Ltd', acme],
      [SLUG, { kind: 'moved' as const, nameSlug: 'acme-limited' }],
      [SLUG, null],
    ] as const) {
      const { asked, all } = reads(company);
      expect(await loadPage(slug, all)).toEqual({
        company,
        profile: null,
        timeline: null,
      });
      expect(asked).toEqual([`company:${slug}`]);
    }
  });

  test('a failed profile reads as an outage, and no timeline is read without it', async () => {
    const { asked, all } = reads(acme, {
      profile: async () => {
        throw new Error('Companies House down');
      },
    });
    const page = await loadPage(SLUG, all);
    expect(page.profile).toEqual(PROFILE_UNAVAILABLE);
    expect(page.timeline).toBeNull();
    expect(asked).toEqual([`company:${SLUG}`]);
  });

  test('a failed timeline leaves the page without one, never takes it down', async () => {
    const { all } = reads(acme, {
      timeline: async () => {
        throw new Error('trail read failed');
      },
    });
    const page = await loadPage(SLUG, all);
    expect(page.profile?.kind).toBe('found');
    expect(page.timeline).toBeNull();
  });
});

describe('answerPage', () => {
  const UNTIL = 1_800_000_000_000;

  /** A data call whose steps record the order they ran in. */
  function call(steps: {
    allowed: boolean;
    admitted: { status: 'admitted' } | { status: 'limited'; until: number };
  }) {
    const ran: string[] = [];
    const answer = answerPage({
      allowed: async () => {
        ran.push('check');
        return steps.allowed;
      },
      admitted: async () => {
        ran.push('count');
        return steps.admitted;
      },
      load: async () => {
        ran.push('load');
        return 'page';
      },
    });
    return { answer, ran };
  }

  test('a call the check refuses is neither counted nor read', async () => {
    const { answer, ran } = call({
      allowed: false,
      admitted: { status: 'admitted' },
    });
    expect(await answer).toEqual({ status: 'denied' });
    expect(ran).toEqual(['check']);
  });

  test('an allowed call is counted, then answered with the page', async () => {
    const { answer, ran } = call({
      allowed: true,
      admitted: { status: 'admitted' },
    });
    expect(await answer).toEqual({ status: 'ok', page: 'page' });
    expect(ran).toEqual(['check', 'count', 'load']);
  });

  test('a view over the limit reads nothing and says when more can be opened', async () => {
    const { answer, ran } = call({
      allowed: true,
      admitted: { status: 'limited', until: UNTIL },
    });
    expect(await answer).toEqual({ status: 'limited', until: UNTIL });
    expect(ran).toEqual(['check', 'count']);
  });
});

describe('pageOf', () => {
  test('the page of an answered call, and a refusal by name', () => {
    expect(pageOf({ status: 'ok', page: 'page' })).toBe('page');
    expect(() => pageOf({ status: 'denied' })).toThrow(PageDataRefusedError);
  });

  test('a view over the limit is thrown with the time it names', () => {
    let thrown: unknown;
    try {
      pageOf({ status: 'limited', until: 1_800_000_000_000 });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(PageLimitError);
    expect((thrown as PageLimitError).until).toBe(1_800_000_000_000);
  });
});

describe('companyPageCache', () => {
  const MINUTE = 60 * 1000;
  const complete: PageFreshness = { company: found, profile, timeline };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /**
   * Reads the page as the route's loader does, through a client made as the app makes its own
   * (`router.tsx`: an unwatched query is dropped after ten minutes unless its options say
   * otherwise), counting the reads that reach the data call.
   */
  function reader(page: PageFreshness, cache: object = companyPageCache(SLUG)) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { gcTime: 10 * MINUTE } },
    });
    let calls = 0;
    const read = () =>
      queryClient.fetchQuery({
        queryKey: ['company-page', SLUG],
        queryFn: async () => {
          calls += 1;
          return page;
        },
        ...cache,
      });
    return { read, calls: () => calls };
  }

  test('a page read is kept past the ten minutes an unwatched query lasts: a return to it within the day makes no data call', async () => {
    const { read, calls } = reader(complete);
    await read();
    jest.advanceTimersByTime(11 * MINUTE);
    await read();
    jest.advanceTimersByTime(23 * 60 * MINUTE);
    await read();
    expect(calls()).toBe(1);
  });

  test('without it, the same return after ten minutes reads the page again', async () => {
    const { read, calls } = reader(complete, {
      staleTime: Number.POSITIVE_INFINITY,
    });
    await read();
    jest.advanceTimersByTime(11 * MINUTE);
    await read();
    expect(calls()).toBe(2);
  });

  test('once the window is over the page is read again', async () => {
    const { read, calls } = reader(complete);
    await read();
    jest.advanceTimersByTime(PAGE_KEPT_MS + 1000);
    await read();
    expect(calls()).toBe(2);
  });

  test('a miss is read again on every visit, kept or not', async () => {
    const { read, calls } = reader({
      company: null,
      profile: null,
      timeline: null,
    });
    await read();
    await read();
    expect(calls()).toBe(2);
  });

  test('a page is kept for the limit’s window, which a timer can hold', () => {
    expect(companyPageCache(SLUG).gcTime).toBe(PAGE_KEPT_MS);
    expect(PAGE_KEPT_MS).toBe(VIEW_WINDOW_SECONDS * 1000);
    expect(PAGE_KEPT_MS).toBeLessThan(2 ** 31);
  });
});
