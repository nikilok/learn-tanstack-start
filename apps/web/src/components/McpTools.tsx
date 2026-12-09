import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import '@mcp-b/global';

import { companyPageQueryOptions } from '../api/companyPage';
import { searchHmrcQueryOptions } from '../api/hmrc';
import { limitedUntil, limitToolNote } from '../lib/page-limit/limit';
import { formatLocation, titleCase } from '../utils';

/**
 * Registers browser-side MCP tools with `navigator.modelContext` (via
 * `@mcp-b/global`) so AI agents can query UK visa sponsor data through the
 * same server fns the UI uses: `search_uk_visa_sponsors` for paginated
 * fuzzy search and `get_uk_visa_sponsor_details` for combined HMRC +
 * Companies House detail. Renders nothing; returns early when the MCP host
 * is not available and unregisters all tools on unmount.
 */
export function McpTools() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const ctx = navigator.modelContext;
    if (!ctx) return;

    ctx.registerTool({
      name: 'search_uk_visa_sponsors',
      description:
        'Search for UK companies licensed to sponsor skilled worker visas. Results are merged per company: each returns the company name, location, and a `licences` array in which every entry pairs one visa route with the sponsor licence rating held for THAT route (a company can hold different ratings on different routes, so never mix a rating from one entry with a route from another). A result may match a company’s previous registered name rather than its current one; when that happens, previousName holds the old name that matched the query.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'Company name or partial name to search for (minimum 3 characters)',
          },
          offset: {
            type: 'number',
            description:
              'Pagination offset. Start at 0, increment by 50 to get the next page. Only use when hasMore is true in a previous response.',
          },
        },
        required: ['query'],
      },
      execute: async ({
        query,
        offset = 0,
      }: {
        query: string;
        offset?: number;
      }) => {
        if (!query || query.length < 3) {
          return {
            content: [
              {
                type: 'text',
                text: 'Please provide at least 3 characters to search.',
              },
            ],
          };
        }

        try {
          const result = await queryClient.ensureQueryData(
            searchHmrcQueryOptions(query, offset),
          );

          if (!result.rows.length) {
            return {
              content: [
                {
                  type: 'text',
                  text: `No UK visa sponsors found matching "${query}".`,
                },
              ],
            };
          }

          const formatted = result.rows.map((row) => ({
            name: titleCase(row.organisationName),
            // Only present when the row matched via a previous registered
            // name — explains results whose name doesn't resemble the query
            ...(row.matchedPreviousName
              ? { previousName: titleCase(row.matchedPreviousName) }
              : {}),
            location: formatLocation(row.locality, row.region),
            // Paired, never two independent lists: a route and a rating shown
            // together must come from the same licence row.
            licences: (row.licences ?? []).map((licence) => ({
              visaRoute: titleCase(licence.route),
              rating: titleCase(licence.rating),
            })),
          }));

          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    query,
                    totalResults: formatted.length,
                    hasMore: result.hasMore,
                    sponsors: formatted,
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        } catch (error) {
          console.error('[MCP search_uk_visa_sponsors] failed', error);
          return {
            content: [
              {
                type: 'text',
                text: 'Could not fetch UK visa sponsor search results. Please try again in a moment.',
              },
            ],
            isError: true,
          };
        }
      },
    });

    ctx.registerTool({
      name: 'get_uk_visa_sponsor_details',
      description:
        'Get detailed information about a specific UK visa sponsor by company name, combining HMRC sponsorship data (location, visa routes, sponsor ratings) with Companies House registration data (company number, status, incorporation date, registered address, industry/SIC descriptions). companiesHouse is null when the sponsor has no Companies House record, or when Companies House could not be reached, in which case companiesHouseError says so. Use the exact name returned by search_uk_visa_sponsors for best results.',
      inputSchema: {
        type: 'object',
        properties: {
          companyName: {
            type: 'string',
            description:
              'Full or partial company name (minimum 3 characters). Prefer the exact name returned by search_uk_visa_sponsors.',
          },
        },
        required: ['companyName'],
      },
      execute: async ({ companyName }: { companyName: string }) => {
        if (!companyName || companyName.length < 3) {
          return {
            content: [
              {
                type: 'text',
                text: 'Please provide a company name with at least 3 characters.',
              },
            ],
          };
        }

        try {
          const hmrcResult = await queryClient.ensureQueryData(
            searchHmrcQueryOptions(companyName, 0),
          );

          if (!hmrcResult.rows.length) {
            return {
              content: [
                {
                  type: 'text',
                  text: `No UK visa sponsor found matching "${companyName}".`,
                },
              ],
            };
          }

          const normalised = companyName.toLowerCase();
          const exactRow = hmrcResult.rows.find(
            (row) => row.organisationName.toLowerCase() === normalised,
          );
          const distinctNames = Array.from(
            new Map(
              hmrcResult.rows.map((row) => [
                row.organisationName.toLowerCase(),
                titleCase(row.organisationName),
              ]),
            ).values(),
          );

          // Multiple fuzzy matches with no exact hit — ask the agent to
          // disambiguate instead of silently picking the top-scoring row.
          if (!exactRow && distinctNames.length > 1) {
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    {
                      message: `No exact match for "${companyName}". Multiple sponsors matched this query — call this tool again with one of the exact names below.`,
                      candidates: distinctNames.slice(0, 10),
                    },
                    null,
                    2,
                  ),
                },
              ],
            };
          }

          const top = exactRow ?? hmrcResult.rows[0];
          // One fetch carries the licences and the profile. A failed one
          // leaves both out: the fallback below covers the licences, and the
          // details say they could not be loaded.
          const { page, limited } = await queryClient
            .fetchQuery(companyPageQueryOptions(top.nameSlug))
            .then((loaded) => ({ page: loaded, limited: null }))
            .catch((error: unknown) => ({
              page: null,
              limited: limitedUntil(error),
            }));
          const company = page?.company ?? null;
          const profileResult = page?.profile ?? null;
          const profile =
            profileResult?.kind === 'found' ? profileResult : null;

          // The page fetch keeps the per-licence route↔rating pairing the
          // search aggregate loses. When every pooled row carries one non-null
          // company number the server already vouched they are ONE entity, so
          // take them all — that pools the company's case/punctuation-variant
          // register rows, which a name-string match would drop. Otherwise
          // (unmapped rows, which may be distinct namesake entities) fall back
          // to the exact org string. Deduped by pair: variant rows repeat the
          // same licence.
          const orgKey = top.organisationName.toLowerCase();
          const pool = company?.kind === 'found' ? company.licences : [];
          // `!= null` catches undefined too: a payload shape that simply omits
          // companyNumber would otherwise pass a `!has(null)` check and bypass
          // the namesake guard entirely.
          const numbers = new Set(pool.map((l) => l.companyNumber ?? null));
          const oneEntity = numbers.size === 1 && !numbers.has(null);
          const pooled = oneEntity
            ? pool
            : pool.filter((l) => l.organisationName.toLowerCase() === orgKey);
          const sponsorship =
            pooled.length > 0
              ? [
                  ...new Map(
                    pooled.map((licence) => [
                      `${licence.route}|${licence.typeRating}`,
                      {
                        visaRoute: titleCase(licence.route),
                        rating: titleCase(licence.typeRating),
                      },
                    ]),
                  ).values(),
                ]
              : // No pooled rows (page fetch failed): fall back to the search
                // row's own paired licences before the unpaired lists.
                (top.licences ?? []).length > 0
                ? (top.licences ?? []).map((licence) => ({
                    visaRoute: titleCase(licence.route),
                    rating: titleCase(licence.rating),
                  }))
                : top.routes.map((route) => ({
                    visaRoute: titleCase(route),
                    rating:
                      top.typeRatings.length === 1
                        ? titleCase(top.typeRatings[0])
                        : null,
                  }));

          const details = {
            name: titleCase(top.organisationName),
            location: formatLocation(top.locality, top.region) || null,
            sponsorship,
            // Full rating set, independent of whether pairing succeeded above.
            ratings: top.typeRatings.map(titleCase),
            companiesHouse: profile
              ? {
                  companyNumber: profile.company_number,
                  status: profile.company_status,
                  type: profile.type,
                  incorporatedOn: profile.date_of_creation,
                  lastAccountsFiledTo:
                    profile.accounts?.last_accounts?.made_up_to ?? null,
                  registeredAddress: profile.registered_office_address,
                  industries: profile.sicDescriptions,
                }
              : null,
            // A failure must not read as "no Companies House record", nor the
            // limit on company pages as one to try again shortly.
            ...(page === null
              ? {
                  companiesHouseError:
                    limited === null
                      ? 'Company details could not be loaded. This is not a missing record; try again shortly.'
                      : limitToolNote(limited),
                }
              : profileResult?.kind === 'unavailable'
                ? {
                    companiesHouseError:
                      'Companies House did not respond. This is not a missing record; try again shortly.',
                  }
                : {}),
          };

          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(details, null, 2),
              },
            ],
          };
        } catch (error) {
          console.error('[MCP get_uk_visa_sponsor_details] failed', error);
          return {
            content: [
              {
                type: 'text',
                text: `Could not fetch details for "${companyName}". Please try again in a moment.`,
              },
            ],
            isError: true,
          };
        }
      },
    });

    return () => {
      ctx.unregisterTool('search_uk_visa_sponsors');
      ctx.unregisterTool('get_uk_visa_sponsor_details');
    };
  }, [queryClient]);

  return null;
}
