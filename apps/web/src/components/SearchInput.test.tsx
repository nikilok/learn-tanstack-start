import { describe, expect, test } from 'bun:test';

import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import SearchInput from './SearchInput';

/** The box's markup, offering to ask or not, on a device with the ask shortcut's modifier or none. */
const markup = (askEnabled: boolean, askShortcut: string | null = null) =>
  renderToStaticMarkup(
    <SearchInput
      inputRef={createRef<HTMLInputElement>()}
      defaultValue="software companies in Edinburgh"
      onChange={() => {}}
      askEnabled={askEnabled}
      askShortcut={askShortcut}
    />,
  );

/** The text input's own tag. */
const inputTag = (html: string) => html.match(/<input[^>]*>/)?.[0] ?? '';

describe('SearchInput', () => {
  test("the box is a form, so a phone keyboard's submit key reaches it as Enter does", () => {
    const html = markup(true);
    expect(html).toStartWith('<form');
    expect(html).toContain('enterKeyHint="search"');
  });

  test('a submit before the script loads keeps the page and the text: the form names no page to load', () => {
    const form = markup(true).match(/^<form[^>]*>/)?.[0] ?? '';
    expect(form).toContain('method="dialog"');
    expect(form).not.toContain('action=');
  });

  test('no button in the box submits it: the arrow, the clear and the search icon each do their own thing', () => {
    for (const askEnabled of [true, false]) {
      const buttons = markup(askEnabled).match(/<button[^>]*>/g) ?? [];
      expect(buttons).toHaveLength(askEnabled ? 3 : 2);
      for (const b of buttons) expect(b).toContain('type="button"');
    }
  });

  test('a keyboard’s box shows the ask shortcut as key caps, left of the arrow', () => {
    for (const modifier of ['⌘', 'Ctrl']) {
      const html = markup(true, modifier);
      expect(html).toContain(`<kbd>${modifier}</kbd><kbd>↵</kbd>`);
      expect(html.indexOf('<kbd>')).toBeLessThan(
        html.indexOf('aria-label="Ask this as a question"'),
      );
    }
  });

  test('a phone’s box shows no key caps, and neither does a box with no arrow', () => {
    expect(markup(true, null)).not.toContain('<kbd');
    expect(markup(false, '⌘')).not.toContain('<kbd');
  });

  test('the arrow names its shortcut for both modifiers', () => {
    const arrow =
      markup(true, '⌘').match(
        /<button[^>]*Ask this as a question[^>]*>/,
      )?.[0] ?? '';
    expect(arrow).toContain('aria-keyshortcuts="Meta+Enter Control+Enter"');
  });

  test('the text stops short of what sits beside it: the clear button, the arrow, and from sm up the key caps, wider for Ctrl', () => {
    expect(inputTag(markup(false, '⌘'))).toContain(' pr-10 ');
    const phone = inputTag(markup(true, null));
    expect(phone).toContain(' pr-[5.5rem] ');
    expect(phone).not.toContain('sm:pr-');
    expect(inputTag(markup(true, '⌘'))).toContain(' pr-[5.5rem] sm:pr-[9rem] ');
    expect(inputTag(markup(true, 'Ctrl'))).toContain(
      ' pr-[5.5rem] sm:pr-[10.25rem] ',
    );
  });
});
