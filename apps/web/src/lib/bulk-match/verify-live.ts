/**
 * Live re-verification for the bulk snapshot matcher. A pick is made on the
 * snapshot; before it is committed, the register entry is compared again with
 * the company's live profile, through the same matchers, so a stale snapshot
 * can never commit a wrong match.
 */

import {
  type CHCandidate,
  matchesHmrcLocality,
  matchTierA,
  matchTierASquash,
  matchTierB,
  matchTierD,
  registerNameFor,
} from '../hmrc-ch/pipeline.ts';
import type { CHFullProfile } from '../phase5/decide.ts';
import type { BacklogEntry } from './backlog-index.ts';

export type LiveVerdict = {
  matchMethod: 'exact' | 'exact_squash' | 'previous_name' | 'fuzzy_edit';
  matchScore: number;
};

/** The tier a backlog entry reaches against a company's live profile; null when it reaches none. */
export function verifyAgainstLive(
  entry: Pick<BacklogEntry, 'legal' | 'registerNumber' | 'townCity' | 'county'>,
  profile: CHFullProfile,
): LiveVerdict | null {
  const address = (profile.registered_office_address ?? {}) as {
    locality?: string;
    region?: string;
  };
  const cand: CHCandidate = {
    company_number: profile.company_number,
    company_name: profile.company_name,
    company_status: profile.company_status ?? null,
    previous_company_names:
      (profile.previous_company_names as { name: string }[] | undefined)?.map(
        (p) => p.name,
      ) ?? null,
    locality: address.locality ?? null,
    region: address.region ?? null,
  };
  const name = registerNameFor(
    entry.legal,
    entry.registerNumber,
    profile.company_number,
  );
  const a = matchTierA(name, cand);
  if (a !== null) return { matchMethod: 'exact', matchScore: a };
  const a2 = matchTierASquash(name, cand);
  if (a2 !== null) return { matchMethod: 'exact_squash', matchScore: a2 };
  const b = matchTierB(name, cand);
  if (b !== null) return { matchMethod: 'previous_name', matchScore: b };
  // Fuzzy evidence keeps its resolver gates live: active + locality.
  if (
    profile.company_status === 'active' &&
    matchesHmrcLocality(cand, entry.townCity, entry.county)
  ) {
    const d = matchTierD(entry.legal, cand);
    if (d !== null) return { matchMethod: 'fuzzy_edit', matchScore: d };
  }
  return null;
}
