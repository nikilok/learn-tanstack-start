import { PAGE_KEPT_MS } from '../page-limit/limit';
import type { CompanyExtras } from './extras';

/** How long a refusal of a page's extras stands before a return to the page asks for them again. */
export const EXTRAS_REFUSAL_FRESH_MS = 10 * 60 * 1000;

/**
 * The cache half of the extras query's options: extras loaded are kept as long as their page
 * (`PAGE_KEPT_MS`) and never asked for again meanwhile, and a refusal, the loader's null, is
 * asked again on a return to the page once `EXTRAS_REFUSAL_FRESH_MS` has passed.
 */
export function companyExtrasCache() {
  return {
    staleTime: (query: {
      state: { data: CompanyExtras | null | undefined };
    }) =>
      query.state.data ? Number.POSITIVE_INFINITY : EXTRAS_REFUSAL_FRESH_MS,
    gcTime: PAGE_KEPT_MS,
  };
}

/** getCompanyExtras' answer: the extras, a refusal of the token presented, or `limited` once the session's views are used up (lib/page-limit). */
export type ExtrasResponse =
  | { status: 'ok'; extras: CompanyExtras }
  | { status: 'denied' }
  | { status: 'limited' };

/** The page whose extras are wanted: its slug, the licence rows it rendered and the company it shows. */
export type ExtrasPage = {
  slug: string;
  slugIds: string[];
  companyNumber: string | null;
};

type Mint = (key: string) => Promise<string | null>;

type Load = (
  page: ExtrasPage,
  key: string,
  token: string,
) => Promise<ExtrasResponse>;

/**
 * Loads a page's extras with one token per document, minted on the first load
 * and shared by every later one. A refused token is replaced once, by whichever
 * load gets there first, and the load retried. A second refusal, or a mint that
 * issues no token, resolves null. So does a load over the limit, at once: a
 * fresh token would be answered the same. A mint that fails is dropped, so the
 * load rejects and the next attempt mints again.
 */
export function createExtrasLoader(mint: Mint, load: Load) {
  let current: Promise<string | null> | null = null;

  const mintToken = (key: string) => {
    const minted = mint(key);
    current = minted;
    minted.catch(() => {
      if (current === minted) current = null;
    });
    return minted;
  };

  return async (
    page: ExtrasPage,
    key: string,
  ): Promise<CompanyExtras | null> => {
    const used = current ?? mintToken(key);
    const token = await used;
    if (token === null) return null;
    const first = await load(page, key, token);
    if (first.status === 'ok') return first.extras;
    if (first.status === 'limited') return null;
    // Another load may already have replaced the refused token.
    if (current === used) current = null;
    const fresh = await (current ?? mintToken(key));
    if (fresh === null) return null;
    const second = await load(page, key, fresh);
    return second.status === 'ok' ? second.extras : null;
  };
}
