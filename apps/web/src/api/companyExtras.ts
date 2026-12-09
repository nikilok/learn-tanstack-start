import { companyWebsites } from '@ss/db';
import { queryOptions, skipToken } from '@tanstack/react-query';
import { createServerFn } from '@tanstack/react-start';
import { and, eq } from 'drizzle-orm';

import { db } from '../db.server';
import { pageExtras } from '../lib/company/extras';
import {
  createExtrasLoader,
  type ExtrasPage,
  type ExtrasResponse,
} from '../lib/company/extras-loader';
import { COMPANY_NUMBER_RE } from '../lib/company/ids';
import {
  type CompanyPageRow,
  companyPageRowsSql,
  SLUG_RE,
} from '../lib/company/page-rows';
import { ownerOrBrowser } from '../lib/device/browser-check.server';
import { deviceKey, TOKEN_MAX_LENGTH } from '../lib/device/rpc-input';
import { isSuspended } from '../lib/device/suspended.server';
import { issueToken, tokenMatches } from '../lib/device/token.server';
import { admitRequestView } from '../lib/page-limit/admit.server';
import { PAGE_KEPT_MS } from '../lib/page-limit/limit';
import { websiteLinkSql } from '../lib/websites/link-url';
import { publishableWebsiteGate } from '../lib/websites/publishable';
import { setRpcCacheControl } from './cache-headers';

// A licence row's slugId: an 11-character base64url hash.
const SLUG_ID_RE = /^[\w-]{11}$/;

// A slug holds a handful of licence rows; this only bounds the payload.
const MAX_SLUG_IDS = 50;

/**
 * Server fn issuing a token for a device key; the page calls it before its
 * first extras load. `null` when no token can be issued, the key is
 * suspended, or the request did not come from a browser a person is using —
 * the page then loads no extras. POST and never cached.
 */
const issueExtrasToken = createServerFn({ method: 'POST' })
  .validator((input: unknown) => ({ key: deviceKey(input) }))
  .handler(async ({ data: { key } }) => {
    setRpcCacheControl('private, no-store');
    if (await isSuspended(key)) return { token: null };
    if (!(await ownerOrBrowser('extras'))) return { token: null };
    const token = issueToken(key);
    if (token === null) console.error('[extras] ENGAGE_TOKEN_SECRET not set');
    return { token };
  });

/**
 * Server fn returning a company page's licence numbers and confirmed website,
 * for a device key carrying a live token issued by issueExtrasToken. The page
 * names the licence rows it rendered and the company it shows, and pageExtras
 * answers for exactly those: the page is a cached snapshot, and a mapping
 * change since must not put another company's extras on it. A refused token is
 * `denied`, never an error, and so is a suspended key, whose token may predate
 * its suspension, and a request that did not come from a browser a person is
 * using — a token is the key's, not the browser's, so it is checked on every
 * call. A call past those is counted against what its session may view in a
 * day, apart from its pages, and `limited` once that is used up
 * (lib/page-limit). POST and never cached: the answer depends on the token
 * presented.
 */
const getCompanyExtras = createServerFn({ method: 'POST' })
  .validator((input: unknown) => {
    const key = deviceKey(input);
    const { slug, slugIds, companyNumber, token } = input as Record<
      string,
      unknown
    >;
    if (
      typeof slug !== 'string' ||
      !SLUG_RE.test(slug) ||
      !Array.isArray(slugIds) ||
      slugIds.length === 0 ||
      slugIds.length > MAX_SLUG_IDS ||
      !slugIds.every((id) => typeof id === 'string' && SLUG_ID_RE.test(id)) ||
      !(
        companyNumber === null ||
        (typeof companyNumber === 'string' &&
          COMPANY_NUMBER_RE.test(companyNumber))
      ) ||
      typeof token !== 'string' ||
      token.length > TOKEN_MAX_LENGTH
    ) {
      throw new Error('Invalid input');
    }
    return { slug, slugIds: slugIds as string[], companyNumber, key, token };
  })
  .handler(async ({ data }): Promise<ExtrasResponse> => {
    setRpcCacheControl('private, no-store');
    if (!tokenMatches(data.token, data.key)) return { status: 'denied' };
    if (await isSuspended(data.key)) return { status: 'denied' };
    if (!(await ownerOrBrowser('extras'))) return { status: 'denied' };
    if ((await admitRequestView('extras')).status === 'limited')
      return { status: 'limited' };
    const [found, websites] = await Promise.all([
      db.execute(companyPageRowsSql(data.slug)),
      data.companyNumber === null
        ? []
        : db
            .select({ url: websiteLinkSql() })
            .from(companyWebsites)
            .where(
              and(
                eq(companyWebsites.companyNumber, data.companyNumber),
                publishableWebsiteGate(),
              ),
            )
            .limit(1),
    ]);
    const rows = found.rows as unknown as CompanyPageRow[];
    return {
      status: 'ok',
      extras: pageExtras(rows, data, websites[0]?.url ?? null),
    };
  });

const loadExtras = createExtrasLoader(
  async (key) => (await issueExtrasToken({ data: { key } })).token,
  ({ slug, slugIds, companyNumber }, key, token) =>
    getCompanyExtras({ data: { slug, slugIds, companyNumber, key, token } }),
);

/** React Query options for a page's extras: idle until `key` is known, then loaded once per page and kept as long as the page itself is (`PAGE_KEPT_MS`), so a return to the page loads them no second time. A failed load retries once, and again on reconnect or revisit, but not on every tab focus. */
export const companyExtrasQueryOptions = (
  page: ExtrasPage,
  key: string | null,
) =>
  queryOptions({
    queryKey: ['company-extras', page.slug, page.companyNumber, page.slugIds],
    queryFn: key === null ? skipToken : () => loadExtras(page, key),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: PAGE_KEPT_MS,
    retry: 1,
    refetchOnWindowFocus: false,
  });
