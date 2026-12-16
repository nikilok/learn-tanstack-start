import { describe, expect, test } from 'bun:test';

import { renderToStaticMarkup } from 'react-dom/server';

import ChristmasLogo, { MARK_OFFSET, WORDMARK_VIEW_BOX } from './ChristmasLogo';
import Logo from './Logo';

/** Markup with per-instance ids replaced, so two renders of one logo compare equal. */
const sameIds = (html: string) => html.replace(/mark-[A-Za-z0-9]+/g, 'mark-id');

describe('ChristmasLogo', () => {
  test('carries the original logo unchanged', () => {
    const original = sameIds(renderToStaticMarkup(<Logo className="h-8" />));
    const festive = sameIds(
      renderToStaticMarkup(<ChristmasLogo className="h-8" />),
    );
    expect(festive).toContain(original);
  });

  test("lays the hat over the logo's own frame, so it lands on the lens", () => {
    const original = renderToStaticMarkup(<Logo />);
    expect(original).toContain(`viewBox="${WORDMARK_VIEW_BOX}"`);
    expect(original).toContain(
      `<g transform="translate(${MARK_OFFSET.x}, ${MARK_OFFSET.y})">`,
    );
  });

  test('the hat is decorative: the logo keeps its one accessible name', () => {
    const html = renderToStaticMarkup(<ChristmasLogo />);
    expect(html.match(/aria-label="/g)).toHaveLength(1);
    expect(html).toContain('aria-hidden="true"');
  });

  test('two logos on one page never share a gradient or clip id', () => {
    const html = renderToStaticMarkup(
      <>
        <ChristmasLogo />
        <ChristmasLogo />
      </>,
    );
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(2);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
