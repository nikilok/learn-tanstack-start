import { describe, expect, test } from 'bun:test';

import {
  crowdKey,
  isDiscoveryAggregator,
  isPlatformPage,
} from './crowded-hosts';

describe('crowdKey', () => {
  test('counts www and bare hosts as one', () => {
    expect(crowdKey('WWW.Example.CO.UK')).toBe('example.co.uk');
    expect(crowdKey('example.co.uk.')).toBe('example.co.uk');
  });

  test('keeps every other subdomain', () => {
    expect(crowdKey('uk.example.com')).toBe('uk.example.com');
  });
});

describe('isDiscoveryAggregator', () => {
  const crowded = new Set(['sponsor-list.example', 'nhs.uk']);

  test('a host search returns for many companies is a directory, listed or not', () => {
    expect(isDiscoveryAggregator('sponsor-list.example', crowded)).toBe(true);
    expect(isDiscoveryAggregator('www.sponsor-list.example', crowded)).toBe(
      true,
    );
  });

  test('a listed host needs no crowding', () => {
    expect(isDiscoveryAggregator('www.endole.co.uk', new Set())).toBe(true);
  });

  test('crowding is per host, so a practice on an NHS subdomain keeps its site', () => {
    // nhs.uk service pages appear for thousands of companies; the surgery's own
    // host does not inherit that count.
    expect(isDiscoveryAggregator('eightlandssurgery.nhs.uk', crowded)).toBe(
      false,
    );
  });

  test('an ordinary company site is untouched', () => {
    expect(isDiscoveryAggregator('www.acme-care.example', crowded)).toBe(false);
  });

  test('Google Sites stays a company site even when crowded', () => {
    // One host serves every Google Sites company, so it crosses the threshold
    // (53 companies on 2026-10-20) while each site is still a company's own.
    const withSites = new Set(['sites.google.com']);
    expect(isDiscoveryAggregator('sites.google.com', withSites)).toBe(false);
  });
});

describe('isPlatformPage', () => {
  test("a business's page on a platform subdomain is never its own site", () => {
    // A charity's fundraising page showed its company number only once its
    // scripts ran; the study labels platform-hosted pages listings.
    expect(isPlatformPage('quillmere-trust.raiselysite.com')).toBe(true);
    expect(isPlatformPage('www.quillmere.wixsite.com')).toBe(true);
    expect(isDiscoveryAggregator('quillmere.myshopify.com', new Set())).toBe(
      true,
    );
  });

  test("a business's jobs pages on a careers platform are never its own site", () => {
    // The first walk-3 waves picked a company's careers page on such a platform.
    expect(isPlatformPage('quillmere.career.softgarden.de')).toBe(true);
    expect(isPlatformPage('quillmere.jobs.personio.de')).toBe(true);
    expect(isPlatformPage('boards.greenhouse.io')).toBe(true);
    expect(isPlatformPage('jobs.lever.co')).toBe(true);
    expect(isPlatformPage('quillmere.wd3.myworkdayjobs.com')).toBe(true);
    expect(isPlatformPage('quillmere.applytojob.com')).toBe(true);
    // A business's own careers subdomain is its own site.
    expect(isPlatformPage('careers.quillmere.co.uk')).toBe(false);
  });

  test("a business's listing on a subdomain directory is never its own site", () => {
    // A walk-3 wave picked a firm's listing on such a directory over its own site.
    const none = new Set<string>();
    expect(isDiscoveryAggregator('quillmereukltd.the7.co.uk', none)).toBe(true);
    expect(isDiscoveryAggregator('quillmere.wheree.com', none)).toBe(true);
    expect(isDiscoveryAggregator('quillmereukltd.the7.co.uk.', none)).toBe(
      true,
    );
    // A listed directory, which the sweep reads too, not a platform's page.
    expect(isPlatformPage('quillmereukltd.the7.co.uk')).toBe(false);
  });

  test("a venue's booking page or voucher shop on a platform is never its own site", () => {
    // A walk proved a venue's booking page and another's voucher shop as their websites.
    expect(isPlatformPage('quillmere.bookinglive.com')).toBe(true);
    expect(isPlatformPage('quillmere.vdit.co.uk')).toBe(true);
    expect(isPlatformPage('quillmere.giftpro.co.uk')).toBe(true);
    expect(isPlatformPage('quillmere.wearegifted.co.uk')).toBe(true);
    // A venue's own vouchers subdomain is its own site.
    expect(isPlatformPage('vouchers.quillmere.co.uk')).toBe(false);
  });

  test("a working copy of a site on a host's or an agency's address is never the site", () => {
    // A walk proved a firm's company number on a working copy of its site.
    expect(isPlatformPage('abc.xyz.temporary.site')).toBe(true);
    expect(isPlatformPage('quillmere.basispointdev.com')).toBe(true);
    expect(
      isDiscoveryAggregator('quillmere.basispointdev.com', new Set()),
    ).toBe(true);
  });

  test("a pharmacy's page on its prescriptions app is never its own site", () => {
    // A walk-3 wave picked a pharmacy's page hosted by such an app.
    expect(isPlatformPage('quillmerepharmacy.healthera.co.uk')).toBe(true);
  });

  test("a school's, a practice's or a university's shared domain is not a platform", () => {
    expect(isPlatformPage('quillmere-primary.herts.sch.uk')).toBe(false);
    expect(isPlatformPage('quillmere.scot.nhs.uk')).toBe(false);
    expect(isPlatformPage('chem.ox.ac.uk')).toBe(false);
  });

  test('only the platform itself or a subdomain of it, never a lookalike', () => {
    expect(isPlatformPage('wixsite.com')).toBe(true);
    expect(isPlatformPage('notwixsite.com')).toBe(false);
    expect(isPlatformPage('quillmere.co.uk')).toBe(false);
  });
});
