import { describe, expect, test } from 'bun:test';

import { isOnSite, rejectedSitesOf, rejectSite } from './rejected-site';

// A club matched to its community trust's site, which search banked several times.
const trust = 'https://www.club-trust.org';
const banked = [
  'https://www.club-trust.org/about',
  'https://club-trust.org/',
  'https://shop.club-trust.org/kit',
  'https://www.club.co.uk/',
];
/** A row that keeps no site as rejected yet. */
const row = (url: string | null, candidates: unknown) => ({
  url,
  candidates,
  rejectedSites: null,
});

describe('rejectSite', () => {
  test('a row holding the site goes back to none, the site leaves its candidates, and the row keeps it as rejected', () => {
    expect(rejectSite(row(trust, banked), trust)).toEqual({
      reset: true,
      stripped: true,
      candidates: ['https://www.club.co.uk/'],
      rejectedSites: ['club-trust.org'],
    });
  });

  test('a row already reset keeps nothing of the site to choose again', () => {
    // The reset that only cleared the URL: the walk's next version chose it again.
    expect(rejectSite(row(null, banked), 'https://club-trust.org')).toEqual({
      reset: false,
      stripped: true,
      candidates: ['https://www.club.co.uk/'],
      rejectedSites: ['club-trust.org'],
    });
  });

  test("a row on another site keeps it, and loses only the rejected site's candidates", () => {
    expect(rejectSite(row('https://www.club.co.uk', banked), trust)).toEqual({
      reset: false,
      stripped: true,
      candidates: ['https://www.club.co.uk/'],
      rejectedSites: ['club-trust.org'],
    });
  });

  test('a row clean of the site still keeps it as rejected, so a later search cannot bank it', () => {
    // Stripped before rows kept their rejected sites: nothing on the row said so.
    const candidates = ['https://www.club.co.uk/'];
    expect(rejectSite(row(null, candidates), trust)).toEqual({
      reset: false,
      stripped: false,
      candidates,
      rejectedSites: ['club-trust.org'],
    });
    expect(rejectSite(row(null, null), trust)).toEqual({
      reset: false,
      stripped: false,
      candidates: null,
      rejectedSites: ['club-trust.org'],
    });
  });

  test('a row that already shows the rejection is left as it is', () => {
    const kept = { ...row(null, []), rejectedSites: ['club-trust.org'] };
    expect(rejectSite(kept, trust)).toBeNull();
    // Its subdomain is covered by the site the row keeps.
    expect(rejectSite(kept, 'https://shop.club-trust.org')).toBeNull();
  });

  test('a second rejected site joins the first', () => {
    const kept = { ...row(null, []), rejectedSites: ['club-trust.org'] };
    expect(
      rejectSite(kept, 'https://other-club.example')?.rejectedSites,
    ).toEqual(['club-trust.org', 'other-club.example']);
  });

  test('only the site and its subdomains, never a host that merely ends like it', () => {
    const candidates = [
      'https://notclub-trust.org/',
      'https://club-trust.org.evil.example/',
      'not a url',
      42,
    ];
    expect(rejectSite(row(null, candidates), trust)).toMatchObject({
      stripped: false,
      candidates,
    });
  });

  test('a row banking no candidates is still taken off the site', () => {
    expect(rejectSite(row(trust, null), trust)).toEqual({
      reset: true,
      stripped: false,
      candidates: null,
      rejectedSites: ['club-trust.org'],
    });
  });

  test('the rejected site must be a URL', () => {
    expect(() => rejectSite(row(null, []), 'club-trust')).toThrow();
  });
});

describe('isOnSite', () => {
  test('a site and its subdomains, never a host that merely ends like it', () => {
    expect(isOnSite('club-trust.org', 'club-trust.org')).toBe(true);
    expect(isOnSite('shop.club-trust.org', 'club-trust.org')).toBe(true);
    expect(isOnSite('notclub-trust.org', 'club-trust.org')).toBe(false);
    expect(isOnSite('club-trust.org', 'shop.club-trust.org')).toBe(false);
  });
});

describe('rejectedSitesOf', () => {
  test('reads the list a row keeps, and none from a row that keeps no list', () => {
    expect(rejectedSitesOf(['club-trust.org', 7, null])).toEqual([
      'club-trust.org',
    ]);
    for (const stored of [null, undefined, 'club-trust.org', {}]) {
      expect(rejectedSitesOf(stored)).toEqual([]);
    }
  });
});
