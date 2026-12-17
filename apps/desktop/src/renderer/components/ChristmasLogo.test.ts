import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ChristmasLogo, MARK_OFFSET, WORDMARK_VIEW_BOX } from './ChristmasLogo';
import { Logo } from './Logo';

afterEach(() => {
  setSystemTime();
});

/** The title bar's logo as markup, at whatever time the clock is set to. */
const render = () =>
  renderToStaticMarkup(
    createElement(ChristmasLogo, { className: 'h-7 w-auto' }),
  );

describe('ChristmasLogo', () => {
  test('wears the hat in the season, by the local clock', () => {
    setSystemTime(new Date(2026, 11, 16, 12));
    const html = render();
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('rotate(-20 60 60)');
  });

  test('is the plain logo, in the same wrapper, from 6 January', () => {
    setSystemTime(new Date(2027, 0, 6, 0, 0));
    const html = render();
    expect(html).not.toContain('aria-hidden="true"');
    expect(html).toBe(
      `<span class="relative block">${renderToStaticMarkup(
        createElement(Logo, { className: 'h-7 w-auto' }),
      )}</span>`,
    );
  });

  test("lays the hat over the logo's own frame, so it lands on the lens", () => {
    const logo = renderToStaticMarkup(createElement(Logo));
    expect(logo).toContain(`viewBox="${WORDMARK_VIEW_BOX}"`);
    expect(logo).toContain(
      `<g transform="translate(${MARK_OFFSET.x}, ${MARK_OFFSET.y})">`,
    );
  });
});
