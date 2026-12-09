import { createFileRoute, Link } from '@tanstack/react-router';

export const Route = createFileRoute('/terms')({
  head: () => ({
    meta: [
      { title: 'Terms of Service — SponsorSearch.co.uk' },
      {
        name: 'description',
        content: 'Terms of service for SponsorSearch.co.uk',
      },
    ],
  }),
  component: TermsOfService,
});

/**
 * Static `/terms` page: the terms for using the site, the kinds of access they
 * do not allow, and what can follow. Purely presentational.
 */
function TermsOfService() {
  return (
    <main className="page-wrap mx-auto max-w-2xl px-4 py-12 text-(--sea-ink) [&_a]:text-(--link-blue) [&_h1]:text-3xl [&_h1]:font-bold [&_h2]:mt-8 [&_h2]:text-xl [&_h2]:font-semibold [&_li]:mt-2 [&_li]:leading-relaxed [&_p]:mt-3 [&_p]:leading-relaxed [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-6">
      <h1>Terms of Service</h1>
      <p className="text-(--sea-ink-soft)">Last updated: 9 December 2026</p>

      <p>
        These terms apply to your use of SponsorSearch.co.uk and the
        SponsorSearch desktop app (together, &ldquo;the site&rdquo;). By using
        the site you agree to them. If you do not agree, please do not use it.
      </p>

      <h2>Who we are</h2>
      <p>
        SponsorSearch.co.uk is a free tool that helps people search the UK Home
        Office register of licensed visa sponsors. It is operated by Nikil
        Kuruvilla (&ldquo;we&rdquo;, &ldquo;us&rdquo;).
      </p>

      <h2>Using the site</h2>
      <p>
        The site is for people looking up employers, for example while searching
        for a job with visa sponsorship. You are welcome to browse, search and
        read it, and to share links to its pages. You must use it lawfully, and
        you must not disrupt the site or anyone else&apos;s use of it.
      </p>

      <h2>Automated access is not allowed</h2>
      <p>
        The site is made for people using it in a web browser. Unless we have
        agreed otherwise with you in writing, you must not access the site or
        collect its content by automated means. That includes:
      </p>
      <ul>
        <li>scripts, bots, crawlers, spiders and scrapers;</li>
        <li>web browsers driven by software rather than by a person;</li>
        <li>
          requesting the site&apos;s data directly from its servers instead of
          through its pages;
        </li>
        <li>
          downloading pages, search results or company details in bulk, or
          copying a substantial part of the site&apos;s content.
        </li>
      </ul>
      <p>
        You must not use content from the site to train or improve AI models, or
        to build a database or service that republishes it. You must not try to
        get around any block, usage limit or security check on the site.
      </p>
      <p>
        Search engines that index the site for their public search results, AI
        assistants that fetch a page because a person asked them to, and
        services that show a preview of a shared link are welcome, as long as
        they identify themselves honestly and follow our{' '}
        <a href="/robots.txt">robots.txt</a>. If you would like to use the
        site&apos;s data in bulk, or in another way these terms do not allow,
        contact us first.
      </p>

      <h2>Automated access can get you blocked</h2>
      <p>
        We monitor how the site is used. If we believe the site is being
        accessed in a way these terms do not allow, we may block that access
        immediately and without notice. A block can cover the whole site, and it
        can be permanent.
      </p>
      <p>
        A block may also affect other people who share the same network, such as
        an office or a mobile network. If you think you have been blocked by
        mistake, contact us. We may also take any other action the law allows.
      </p>

      <h2>The information on the site</h2>
      <p>
        The register of licensed sponsors and the company records shown on the
        site come from public UK government sources: the Home Office and
        Companies House. You can use that data from those sources on the terms
        they publish. These terms cover this site itself: the way it matches,
        organises and presents that data, and its design and software.
      </p>
      <p>
        We work to keep the information accurate and up to date, but we cannot
        guarantee it, and a company&apos;s licence can change at any time. Check
        the official register on GOV.UK before relying on it. Nothing on the
        site is legal or immigration advice.
      </p>

      <h2>Our liability</h2>
      <p>
        The site is provided free of charge and as it is. As far as the law
        allows, we are not liable for any loss that comes from using the site or
        relying on its content. Nothing in these terms limits any liability that
        the law does not allow us to limit.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        We may update these terms from time to time. The date at the top of this
        page shows when they last changed. If you keep using the site after a
        change, the updated terms apply.
      </p>

      <h2>Governing law</h2>
      <p>These terms are governed by the law of England and Wales.</p>

      <h2>Privacy</h2>
      <p>
        Our <Link to="/privacy">Privacy Policy</Link> explains what data we
        collect and why.
      </p>

      <h2>Contact</h2>
      <p>
        If you have questions about these terms, you can reach us on{' '}
        <a href="https://x.com/NikilKuruvilla" target="_blank" rel="noreferrer">
          X (Twitter)
        </a>
        .
      </p>

      <div className="mt-8">
        <Link to="/" search={{ search: '' }} className="text-(--link-blue)">
          &larr; Back to search
        </Link>
      </div>
    </main>
  );
}
