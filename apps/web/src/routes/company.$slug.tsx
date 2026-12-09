import {
  createFileRoute,
  type ErrorComponentProps,
  notFound,
  redirect,
  stripSearchParams,
} from '@tanstack/react-router';
import { ExternalLink, Globe, MapPin } from 'lucide-react';

import {
  LONG_EDGE_CACHE,
  SHORT_EDGE_CACHE,
  setSsrCacheControl,
  setCompanyCacheTag,
} from '../api/cache-headers';
import { companyPageQueryOptions } from '../api/companyPage';
import { isLiveCompanySlug } from '../api/hmrc';
import { requestPathname } from '../api/request-path';
import { AddressMap } from '../components/AddressMap';
import { BackToSearch } from '../components/BackToSearch';
import BingLogo from '../components/BingLogo';
import { CompanyIndustry } from '../components/CompanyIndustry';
import { CompanyLimit } from '../components/CompanyLimit';
import { CompanyScaffold } from '../components/CompanyScaffold';
import { CompanyTimeline } from '../components/CompanyTimeline';
import { DetailField, LABEL_CLASS } from '../components/DetailField';
import DuckDuckGoLogo from '../components/DuckDuckGoLogo';
import GoogleLogo from '../components/GoogleLogo';
import GovUkLogo from '../components/GovUkLogo';
import LinkedInLogo from '../components/LinkedInLogo';
import RatingIcon from '../components/RatingIcon';
import RouteError from '../components/RouteError';
import { SeeMoreLink } from '../components/SeeMoreLink';
import { StatusBadge } from '../components/StatusBadge';
import { useCompanyExtras } from '../hooks/useCompanyExtras';
import { useCompanyView } from '../hooks/useCompanyView';
import {
  type CompanyDisplayInput,
  deriveCompanyDisplay,
} from '../lib/company/display';
import { companyDocumentDegraded } from '../lib/company/document-cache';
import { extrasWanted, pageCompanyNumber } from '../lib/company/extras';
import {
  licenceNumbersLabel,
  licenceNumbersView,
  websiteView,
} from '../lib/company/extras-view';
import type { RouteLicence } from '../lib/company/licences';
import {
  companySearch,
  isShell,
  shellName,
  shownWithoutData,
} from '../lib/company/shell';
import { displayDomain } from '../lib/company/website';
import { limitedUntil } from '../lib/page-limit/limit';
import {
  companySearchName,
  formatAddress,
  formatDate,
  humanizeEnum,
  titleCase,
} from '../utils';
import { buildCanonical } from '../utils/canonical';
import { buildCompanyJsonLd } from '../utils/jsonld';
import { buildSeoHead } from '../utils/seo';

// Grammatical "A, B and C" joiner for the routes and former-names sentences.
const listFormatter = new Intl.ListFormat('en-GB', { type: 'conjunction' });

/**
 * One enclosed row per licence: the visa route and the rating held on THAT
 * route. A real <dl> so the pairing is machine-readable — each route is the
 * term and its rating the definition, which crawlers, assistants and screen
 * readers all resolve. Presentationally the shared background carries the same
 * association for sighted users: rendered as free-floating siblings, a narrow
 * viewport wraps the rating onto its own line where it reads as belonging to
 * the next route, the same mis-pairing two parallel columns cause.
 */
function LicenceStack({ items }: { items: RouteLicence[] }) {
  return (
    <dl className="flex flex-col gap-1.5">
      {items.map(({ route, ratings }) => (
        <div
          key={route}
          className="flex flex-col gap-0.5 rounded-md bg-(--card-row-bg) px-2.5 py-1.5 ring-1 ring-(--card-row-line) ring-inset sm:flex-row sm:items-center sm:justify-between sm:gap-x-4"
        >
          <dt className="font-mono text-xs break-words text-(--sea-ink-soft)">
            {titleCase(route)}
          </dt>
          {/* Right-aligned on desktop so ratings form their own column: run
              inline against the route and the two read as one sentence. */}
          <dd className="flex shrink-0 flex-wrap items-center gap-x-3 sm:justify-end">
            {ratings.map((rating) => (
              <RatingIcon key={rating} rating={rating} />
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Holds the height of `count` lines of text-sm while their values load, so nothing below moves when they land. */
function PendingLines({ count, width }: { count: number; width: string }) {
  return (
    <span aria-hidden className="flex flex-col gap-0.5">
      {Array.from({ length: count }, (_, i) => (
        // oxlint-disable-next-line react/no-array-index-key -- static placeholders never reorder
        <span key={i} className="flex h-5 items-center">
          <span
            className={`h-3.5 ${width} rounded bg-(--sea-ink-soft)/15 motion-safe:animate-pulse`}
          />
        </span>
      ))}
    </span>
  );
}

/** The page while its company loads: the page's frame, with the way back to the search. */
function CompanyPending() {
  const { search } = Route.useSearch();
  return <CompanyScaffold back={<BackToSearch search={search} />} />;
}

/** The page whose load failed: the limit on company pages said in the page's own frame, any other failure as the app's error screen. */
function CompanyError(props: ErrorComponentProps) {
  const until = limitedUntil(props.error);
  if (until === null) return <RouteError {...props} />;
  return <CompanyLimited until={until} />;
}

/** The page while the limit holds: the name its slug spells, when more can be opened, and the way back to the search. It notes a view, as the page it stands in for does. */
function CompanyLimited({ until }: { until: number }) {
  const { search } = Route.useSearch();
  const { slug } = Route.useParams();
  useCompanyView(slug);
  return (
    <CompanyLimit
      name={shellName(slug)}
      until={until}
      back={<BackToSearch search={search} />}
    />
  );
}

export const Route = createFileRoute('/company/$slug')({
  // Keeps the edge's shell mark, or the router would redirect the shell's URL.
  validateSearch: companySearch,
  search: {
    middlewares: [stripSearchParams({ search: '' })],
  },
  // The app shell (marked by the edge, middleware.ts) renders in the browser,
  // so its document carries no company data. Cached like the full page.
  ssr: async ({ params, search }) => {
    if (params.status !== 'success') return undefined;
    const { slug } = params.value;
    if (search.status !== 'success' || !isShell(search.value)) {
      // A company's data renders only at its page's own path, which the edge
      // decides, redirecting other spellings there. A path that still differs
      // here (escapes arrive decoded, so in case) gets the shell.
      const path = requestPathname();
      if (path === null || path === `/company/${slug}`) return undefined;
      setSsrCacheControl(SHORT_EDGE_CACHE);
      return false;
    }
    // The shell stands in only for a live company's own slug. Anything else
    // renders in full, so the loader can 404 it or 301 a renamed one.
    if (!(await isLiveCompanySlug(slug))) return undefined;
    setSsrCacheControl(LONG_EDGE_CACHE);
    setCompanyCacheTag();
    return false;
  },
  pendingComponent: CompanyPending,
  errorComponent: CompanyError,
  // A navigation that outlasts pendingMs shows the frame, and the page
  // replaces it the moment its data lands.
  pendingMinMs: 0,
  // A hover or a touch on a link loads the page's code alone: its data call
  // asks the browser check every time, so it is made for a visit only.
  preload: false,
  loader: async ({ params, location, context: { queryClient } }) => {
    const options = companyPageQueryOptions(params.slug);
    // SSR: per-request cache → ensure. Client: fetchQuery ALONE — via the
    // staleTime fn a complete page returns with no fetch, while a cached
    // miss (null/'moved') is always stale and re-resolves in exactly one
    // fetch (ensureQueryData would return the cached miss without ever
    // refetching; ensure-then-fetch would double-fetch uncached misses).
    // A cached page refetched for what it lacked (a Companies House outage,
    // a missing timeline) stays as it was when the refetch fails.
    const page = import.meta.env.SSR
      ? await queryClient.ensureQueryData(options)
      : await queryClient.fetchQuery(options).catch((error: unknown) => {
          const cached = queryClient.getQueryData(options.queryKey);
          if (cached?.company?.kind === 'found') return cached;
          throw error;
        });
    const { company } = page;

    if (!company) throw notFound();

    // One canonical 301 for rename-moved slugs and slug variants alike.
    // SHORT-cached via the redirect's own headers, never long: slug→slug
    // redirects can invert on a rename flip-flop, and a long-cached one would
    // pin one side of the loop at the edge. Static search value — SSR
    // redirects must not use a functional `search`.
    const redirectToCanonical = (slug: string) =>
      redirect({
        to: '/company/$slug',
        params: { slug },
        search: {
          search: (location.search as { search?: string }).search ?? '',
        },
        statusCode: 301,
        headers: { 'Cache-Control': SHORT_EDGE_CACHE },
      });

    // In the browser too: most first loads are the app shell, rendered there.
    // What a redirect follows is never stale: the data call is never cached,
    // and a moved or variant slug's page is always refetched
    // (`companyPageStaleTime`), so two slugs cannot redirect to each other.
    if (company.kind === 'moved') throw redirectToCanonical(company.nameSlug);

    // Canonicalise slug variants: the fn slug-normalises its input, so
    // /company/Acme-Ltd resolves — but must 301, never serve 200 there.
    if (company.nameSlug !== params.slug)
      throw redirectToCanonical(company.nameSlug);

    const profileResult = page.profile;
    const profile = profileResult?.kind === 'found' ? profileResult : null;
    const { timeline } = page;

    // Short-cache a document built from incomplete data (a Companies House
    // outage, a timeline error, or a first visit racing the profile's
    // background upsert) so the degraded rendering isn't baked in for 30 days.
    const degraded = companyDocumentDegraded({
      profileUnavailable: profileResult?.kind === 'unavailable',
      hasCompanyNumber: Boolean(profile?.company_number),
      timelineLoaded: Boolean(timeline),
    });
    setSsrCacheControl(degraded ? SHORT_EDGE_CACHE : LONG_EDGE_CACHE);
    // Tagged so both purge pipelines reach the document. Unmapped sponsors get
    // the population tag alone — still nightly-purgeable.
    setCompanyCacheTag(profile?.company_number);

    return { sponsor: company, profile, timeline };
  },
  head: ({ match }) => {
    // Same shape the loader returns; CompanyDisplayInput is the one written copy.
    const loaderData = match.loaderData as CompanyDisplayInput | undefined;

    // Without its data, a page is titled from its slug and has no structured data.
    if (
      shownWithoutData({
        loaderData,
        search: match.search,
        status: match.status,
      })
    ) {
      const name = shellName(match.params.slug);
      return buildSeoHead({
        title: `${name} - UK Visa Sponsor | SponsorSearch`,
        description: `${name}. Licensed UK visa sponsor.`,
        canonicalUrl: buildCanonical(match.pathname),
        jsonLd: [],
      });
    }

    // Lead with the Companies House current name; HMRC may hold a stale former name.
    const display = loaderData ? deriveCompanyDisplay(loaderData) : null;
    const name = display?.name ?? 'Company Details';
    const registeredNames = display?.registeredNames ?? [];
    const registeredAs = display?.registeredAs ?? '';
    const location = display?.location ?? '';
    const industry = display?.industry;
    const routes = display?.routes ?? [];
    // Same >2 collapse the visible H1 uses: spelling out six route names blows
    // past the SERP snippet limit and pushes the location out of the snippet.
    const sponsorPhrase =
      routes.length > 2
        ? `Licensed UK visa sponsor across ${routes.length} routes`
        : `Licensed UK ${display?.routesText || 'Skilled Worker'} visa sponsor`;
    const description = [
      industry ? `${name} — ${industry}` : name,
      location ? `${sponsorPhrase} in ${location}` : sponsorPhrase,
      registeredAs ? `Also registered as ${registeredAs}` : '',
    ]
      .filter(Boolean)
      .join('. ');

    const pageTitle = `${name} - UK Visa Sponsor | SponsorSearch`;
    const pageDescription = `${description}.`;
    const canonicalUrl = buildCanonical(match.pathname);

    // schema.org alternateName = every alias the page shows — the visible
    // "previously known as" names (same formerCompanyNames source as the About
    // summary) plus the HMRC "also registered as" names — so the structured
    // data mirrors the on-page copy. Exact-dedup only, NOT normalised: when the
    // HMRC and CH forms differ ("Acme Ltd" vs "Acme Limited") the page shows
    // both, so both belong here; normalising would drop one the copy renders.
    const priorNames = display ? display.formerNames.map(titleCase) : [];
    const alternateName = [...registeredNames, ...priorNames].filter(
      (alt, i, all) => all.indexOf(alt) === i,
    );

    const jsonLd =
      loaderData && display
        ? buildCompanyJsonLd({
            name,
            legalName: display.rawName,
            alternateName,
            // Paired route→rating, not two flat lists: see CompanyJsonLdInput.
            licences: display.routeLicences.map((l) => ({
              route: titleCase(l.route),
              ratings: l.ratings,
            })),
            location,
            industry,
            companyNumber: loaderData.profile?.company_number,
            dateOfCreation: loaderData.profile?.date_of_creation,
            address: loaderData.profile?.registered_office_address,
            canonicalUrl,
            homeUrl: buildCanonical('/'),
          })
        : [];

    return buildSeoHead({
      title: pageTitle,
      description: pageDescription,
      canonicalUrl,
      jsonLd,
    });
  },
  component: CompanyDetail,
});

/**
 * Company detail page combining every HMRC licence row for the slug (visa
 * routes, ratings) with the Companies House profile (status, incorporation
 * date, registered address, SIC descriptions) loaded by the route's `loader`.
 * Preserves the `search` param so the back-link returns to the same query.
 */
function CompanyDetail() {
  const { sponsor, profile, timeline } = Route.useLoaderData();
  const { search } = Route.useSearch();
  const { slug } = Route.useParams();
  const primaryRowCompany = sponsor.licences[0]?.companyNumber ?? null;
  const pageCompany = pageCompanyNumber(
    profile?.company_number,
    primaryRowCompany,
  );
  const extras = useCompanyExtras(
    {
      slug: sponsor.nameSlug,
      slugIds: sponsor.licences.map((l) => l.slugId),
      companyNumber: pageCompany,
    },
    extrasWanted(sponsor.extras, pageCompany, primaryRowCompany),
  );
  const licenceNumbers = licenceNumbersView(sponsor.extras, extras);
  const website = websiteView(sponsor.extras, extras);

  useCompanyView(slug);

  // Shared derivations — the same values head() feeds the meta/JSON-LD from.
  const display = deriveCompanyDisplay({ sponsor, profile });
  const {
    name: displayName,
    routes,
    routesText,
    ratings,
    routeLicences: licences,
  } = display;
  // Noise-stripped query so external searches land on the right company.
  const searchQuery = encodeURIComponent(companySearchName(displayName));
  const alsoRegisteredAs = display.registeredAs || null;
  const ratingsText = ratings.map(titleCase).join(', ');
  const displayLocation = display.location;
  const industry = display.industry;
  const sicEntries = display.sicEntries;
  // Former names from Companies House (derived once, shared with head()).
  const formerNames = display.formerNames;
  const incorporated = formatDate(profile?.date_of_creation);
  // When the ratings differ by route, the summary must say WHICH is which —
  // "A-rated and B-rated sponsor status" leaves a reader (or an LLM quoting
  // this page) to guess, and guessing by order is wrong half the time.
  const rating = display.licencesVary
    ? listFormatter.format(display.licencePhrases)
    : display.ratingText;
  // Shared by both card slots (no-profile card and the CH profile card). A
  // company can hold one number per licence row; several render stacked.
  const licenceNumberField = licenceNumbers.kind !== 'hidden' && (
    <DetailField
      label={licenceNumbersLabel(licenceNumbers)}
      literal
      value={
        licenceNumbers.kind === 'pending' ? (
          <PendingLines count={licenceNumbers.count} width="w-20" />
        ) : licenceNumbers.numbers.length > 1 ? (
          <span className="flex flex-col gap-0.5">
            {licenceNumbers.numbers.map((n) => (
              <span key={n}>{n}</span>
            ))}
          </span>
        ) : (
          licenceNumbers.numbers[0]
        )
      }
    />
  );
  // Mixed ratings need their own sentence — "holding B-rated for Skilled
  // Worker … sponsor status" is not a sentence, and cramming the pairs into
  // the clause is what made the aggregate phrasing tempting in the first place.
  const locationClause = displayLocation ? ` based in ${displayLocation}` : '';
  // ONE enumeration per paragraph. When the licences vary, the pair list is
  // the enumeration and the opening sentence stays generic; otherwise the
  // opening sentence carries the route list and the pair list is skipped.
  const intro = display.licencesVary
    ? `${displayName} is a licensed UK visa sponsor${locationClause}. Its UK Home Office sponsor licences are ${rating}.`
    : `${displayName} is a licensed UK ${routesText} visa sponsor${locationClause}, holding ${rating} sponsor status on the UK Home Office register.`;
  let background = '';
  if (incorporated && industry) {
    background = `The company was incorporated on ${incorporated} and operates in ${industry}.`;
  } else if (incorporated) {
    background = `The company was incorporated on ${incorporated}.`;
  } else if (industry) {
    background = `The company operates in ${industry}.`;
  }
  // Deliberately does NOT repeat the route list — the paragraph already
  // enumerated it once, in whichever sentence carried it.
  const outro = display.licencesVary
    ? `${displayName} can sponsor international workers on ${routes.length > 1 ? 'these routes' : 'this route'} under its current Home Office licence.`
    : `${displayName} can sponsor international workers for the UK ${routesText} ${routes.length > 1 ? 'visa routes' : 'visa'} under its current Home Office licence.`;
  const registered = alsoRegisteredAs
    ? `It appears on the UK Home Office sponsor register as ${alsoRegisteredAs}.`
    : '';
  const history = formerNames.length
    ? `It was previously known as ${listFormatter.format(formerNames.map(titleCase))}.`
    : '';
  const summary = [intro, registered, background, history, outro]
    .filter(Boolean)
    .join(' ');

  return (
    <main className="page-wrap min-h-[50vh] px-4 py-16">
      <section className="mx-auto max-w-2xl">
        <div className="page-flip-details">
          <div className="rounded-lg bg-(--sponsor-card-bg) p-6 shadow-(--shadow-card)">
            <h1 className="text-xl font-semibold text-(--sea-ink)">
              {displayName}
            </h1>
            <p className="mt-1 text-sm text-(--sea-ink)">
              {routes.length > 2
                ? `Licensed UK visa sponsor across ${routes.length} routes`
                : `Licensed UK ${routesText} visa sponsor`}
              {displayLocation ? ` in ${displayLocation}` : ''}
            </p>
            {alsoRegisteredAs && (
              <p className="mt-1 text-sm text-(--sea-ink-soft)">
                Also registered with HMRC as {alsoRegisteredAs}
              </p>
            )}
            <CompanyIndustry entries={sicEntries} />
            <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <DetailField
                label="Location"
                value={displayLocation || 'Not specified'}
              />
              {profile?.company_status && (
                <DetailField
                  label="Status"
                  value={<StatusBadge status={profile.company_status} />}
                  valueClassName="mt-1"
                />
              )}
              {/* Single licence: no pairing to confuse, so keep the compact
                  two-cell layout. Several: one field pairing each route with
                  the rating held ON that route — as two adjacent columns a
                  reader pairs them by eye, and a company can be A-rated on one
                  route and B-rated on another. */}
              {licences.length === 1 ? (
                <>
                  <DetailField
                    label="Visa Route"
                    value={titleCase(licences[0].route)}
                  />
                  <DetailField label="Rating" value={ratingsText} />
                </>
              ) : (
                <DetailField
                  label="Visa Routes & Ratings"
                  className="col-span-2 sm:col-span-4"
                  valueClassName="mt-1.5"
                  value={<LicenceStack items={licences} />}
                />
              )}
              {/* No CH mapping → no second section, so surface the licence here instead. */}
              {!profile && licenceNumberField}
            </dl>
          </div>

          {profile && (
            <div className="glass mt-4 rounded-lg p-6">
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                {formatDate(profile.date_of_creation) && (
                  <DetailField
                    label="Incorporated"
                    value={formatDate(profile.date_of_creation)}
                  />
                )}

                {profile.type && (
                  <DetailField
                    label="Company Type"
                    value={humanizeEnum(profile.type)}
                  />
                )}

                {profile.accounts?.last_accounts?.made_up_to && (
                  <DetailField
                    label="Last Accounts Filed"
                    value={formatDate(
                      profile.accounts.last_accounts.made_up_to,
                    )}
                  />
                )}

                {profile.company_number && (
                  <DetailField
                    label="Registration No."
                    value={profile.company_number}
                    literal
                  />
                )}

                {licenceNumberField}

                {formatAddress(profile.registered_office_address) && (
                  <DetailField
                    label="Registered Address"
                    className="col-span-2 sm:col-span-4"
                    valueClassName="mt-1 text-sm"
                    value={
                      <>
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(formatAddress(profile.registered_office_address))}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-(--sea-ink-soft) no-underline hover:text-(--sea-ink)"
                        >
                          <MapPin size={14} className="shrink-0" />
                          {formatAddress(profile.registered_office_address)}
                          <ExternalLink size={12} className="shrink-0" />
                        </a>
                        <div className="-mx-6 mt-3 -mb-6 overflow-hidden rounded-b-lg">
                          <AddressMap
                            address={formatAddress(
                              profile.registered_office_address,
                            )}
                            companyName={displayName}
                          />
                        </div>
                      </>
                    }
                  />
                )}
              </dl>
            </div>
          )}
        </div>

        <section className="mt-6" aria-labelledby="sponsor-about-heading">
          <h2 id="sponsor-about-heading" className={LABEL_CLASS}>
            About
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-(--sea-ink-soft)">
            {summary}
          </p>
        </section>

        {website.kind !== 'hidden' && (
          <section
            className="mt-6"
            aria-labelledby="company-website-heading"
            aria-busy={website.kind === 'pending'}
          >
            <h2 id="company-website-heading" className={LABEL_CLASS}>
              Website
            </h2>
            {/* The domain, not the word "Website", so the reader can see where
                the link goes before taking it. How we confirmed it is
                deliberately not stated: that method is ours to keep. */}
            {website.kind === 'pending' ? (
              <span className="mt-1 inline-flex">
                <PendingLines count={1} width="w-44" />
              </span>
            ) : (
              <a
                href={website.url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1.5 text-sm font-medium text-(--link-blue) no-underline hover:underline"
              >
                <Globe size={14} className="shrink-0" aria-hidden="true" />
                <span className="break-all">{displayDomain(website.url)}</span>
                <ExternalLink
                  size={12}
                  className="shrink-0"
                  aria-hidden="true"
                />
              </a>
            )}
          </section>
        )}

        {timeline && (
          <section className="mt-6" aria-labelledby="company-timeline-heading">
            <h2 id="company-timeline-heading" className={LABEL_CLASS}>
              Timeline
            </h2>
            <CompanyTimeline events={timeline.events} />
          </section>
        )}

        <section className="mt-6" aria-labelledby="see-more-heading">
          <h2 id="see-more-heading" className={`mb-2 ${LABEL_CLASS}`}>
            See more on
          </h2>
          <div className="flex flex-wrap gap-4 sm:gap-x-2">
            {/* GOV.UK needs the Companies House record; the search engines query by name. */}
            {profile?.company_number && (
              <SeeMoreLink
                href={`https://find-and-update.company-information.service.gov.uk/company/${profile.company_number}`}
                logo={<GovUkLogo className="h-5 w-auto" />}
              />
            )}
            <SeeMoreLink
              href={`https://www.google.com/search?q=${searchQuery}`}
              logo={<GoogleLogo className="brand-mark h-5 w-auto" />}
              label="Google"
              ariaLabel={`Search Google for ${displayName}`}
            />
            <SeeMoreLink
              href={`https://www.bing.com/search?q=${searchQuery}`}
              logo={<BingLogo className="brand-mark h-5 w-auto" />}
              label="Bing"
              ariaLabel={`Search Bing for ${displayName}`}
            />
            <SeeMoreLink
              href={`https://duckduckgo.com/?q=${searchQuery}`}
              logo={<DuckDuckGoLogo className="brand-mark h-5 w-auto" />}
              label="DuckDuckGo"
              ariaLabel={`Search DuckDuckGo for ${displayName}`}
            />
            <SeeMoreLink
              href={`https://www.linkedin.com/search/results/companies/?keywords=${searchQuery}`}
              logo={<LinkedInLogo className="brand-mark h-5 w-auto" />}
              label="LinkedIn"
              ariaLabel={`Search LinkedIn for ${displayName}`}
            />
          </div>
        </section>

        <BackToSearch search={search} />
      </section>
    </main>
  );
}
