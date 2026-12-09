import { describe, expect, test } from 'bun:test';

import {
  arrowPress,
  boxBlur,
  enterIntent,
  enterOpensRow,
  isAskShortcut,
  keepEnter,
  listTakesEnter,
  offerStands,
  settleEnterIntent,
  shortcutPress,
  submitPress,
} from './enter';

const TEXT = 'care homes in leeds';

describe('enterIntent', () => {
  test('a press while the text is still being searched, or not yet committed, is remembered; a settled or running one, or an empty box, is not', () => {
    expect(
      enterIntent(TEXT, {
        search: 'care homes in',
        loading: false,
        asking: false,
      }),
    ).toBe(TEXT);
    expect(
      enterIntent(`${TEXT} `, { search: TEXT, loading: true, asking: false }),
    ).toBe(TEXT);
    expect(
      enterIntent(TEXT, { search: TEXT, loading: false, asking: false }),
    ).toBeNull();
    expect(
      enterIntent(TEXT, {
        search: 'care homes in',
        loading: true,
        asking: true,
      }),
    ).toBeNull();
    expect(
      enterIntent('  ', { search: '', loading: true, asking: false }),
    ).toBeNull();
  });
});

describe('settleEnterIntent', () => {
  const at = { typed: TEXT, search: TEXT };

  test('asks once the offer is on for the text; holds while its search runs or the URL lags; drops when the text moved on or the search settled without the offer', () => {
    expect(
      settleEnterIntent(TEXT, { ...at, eligible: true, loading: false }),
    ).toBe('ask');
    expect(
      settleEnterIntent(TEXT, { ...at, eligible: false, loading: true }),
    ).toBe('hold');
    expect(
      settleEnterIntent(TEXT, {
        ...at,
        search: 'care homes in',
        eligible: false,
        loading: false,
      }),
    ).toBe('hold');
    expect(
      settleEnterIntent(TEXT, { ...at, eligible: false, loading: false }),
    ).toBe('drop');
    expect(
      settleEnterIntent(TEXT, {
        ...at,
        typed: `${TEXT} today`,
        eligible: true,
        loading: false,
      }),
    ).toBe('drop');
  });
});

describe('offerStands', () => {
  test('the offer stands for the committed text only: text typed since waits for its own search', () => {
    expect(offerStands(TEXT, { search: TEXT, eligible: true })).toBe(true);
    expect(offerStands(`${TEXT} `, { search: TEXT, eligible: true })).toBe(
      true,
    );
    expect(offerStands(`${TEXT} today`, { search: TEXT, eligible: true })).toBe(
      false,
    );
    expect(offerStands(TEXT, { search: TEXT, eligible: false })).toBe(false);
  });
});

describe('listTakesEnter', () => {
  const keyboard = true;

  test('"care homes" is listed and " in leeds" typed on: until that text is committed the rows are the earlier text’s, and Enter opens none of them', () => {
    const listed = { keyboard, typed: 'care homes', search: 'care homes' };
    expect(listTakesEnter(listed)).toBe(true);
    const typedOn = { ...listed, typed: 'care homes in leeds' };
    expect(listTakesEnter(typedOn)).toBe(false);
    // The top row is highlighted all the while: it is the text that decides.
    expect(enterOpensRow(0, listTakesEnter(typedOn))).toBe(false);
    // Committed, the rows are this text's own again.
    expect(
      enterOpensRow(0, listTakesEnter({ ...typedOn, search: typedOn.typed })),
    ).toBe(true);
  });

  test('a text cut back is as stale as one typed on', () => {
    expect(
      listTakesEnter({ keyboard, typed: 'care', search: 'care homes' }),
    ).toBe(false);
  });

  test('a space typed after the committed text leaves the rows its own', () => {
    expect(
      listTakesEnter({ keyboard, typed: 'care homes ', search: 'care homes' }),
    ).toBe(true);
  });

  test('a filter set with no text has an empty box and lists for no text: the rows are current', () => {
    expect(listTakesEnter({ keyboard, typed: '', search: '' })).toBe(true);
  });

  test('a question’s answer is listed for the question the box shows, so Enter opens its rows', () => {
    const question = 'accountants in leeds';
    expect(
      listTakesEnter({ keyboard, typed: question, search: question }),
    ).toBe(true);
    // Typed on since: the answer is the earlier question's.
    expect(
      listTakesEnter({ keyboard, typed: `${question} city`, search: question }),
    ).toBe(false);
  });

  test('Back under a focused box lists "care homes" while the box still shows "nursing": Enter opens none of those rows', () => {
    expect(
      listTakesEnter({ keyboard, typed: 'nursing', search: 'care homes' }),
    ).toBe(false);
  });

  test('a touch keyboard’s Enter is never the list’s, whatever the text', () => {
    expect(
      listTakesEnter({
        keyboard: false,
        typed: 'care homes',
        search: 'care homes',
      }),
    ).toBe(false);
  });
});

describe('enterOpensRow', () => {
  test("a keyboard's Enter opens the highlighted row; a phone keyboard's search key opens none, though a name search lists its top row highlighted", () => {
    expect(enterOpensRow(0, true)).toBe(true);
    expect(enterOpensRow(3, true)).toBe(true);
    expect(enterOpensRow(0, false)).toBe(false);
    expect(enterOpensRow(3, false)).toBe(false);
  });

  test('with no row highlighted Enter opens nothing, keyboard or not', () => {
    expect(enterOpensRow(-1, true)).toBe(false);
    expect(enterOpensRow(-1, false)).toBe(false);
  });
});

describe('submitPress', () => {
  test("a submit of the box is the press, once, and never loads a page: a phone keyboard's search key submits as Enter does", () => {
    let prevented = 0;
    let pressed = 0;
    submitPress({ preventDefault: () => prevented++ }, () => pressed++);
    expect(prevented).toBe(1);
    expect(pressed).toBe(1);
  });

  test('a box with nobody to hand the press to still keeps the page', () => {
    let prevented = 0;
    submitPress({ preventDefault: () => prevented++ });
    expect(prevented).toBe(1);
  });
});

describe('the ask shortcut', () => {
  const plain = {
    key: 'Enter',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  };
  const cmd = { ...plain, metaKey: true };
  const ctrl = { ...plain, ctrlKey: true };

  test('Enter with ⌘ or with Ctrl is the shortcut', () => {
    expect(isAskShortcut(cmd)).toBe(true);
    expect(isAskShortcut(ctrl)).toBe(true);
  });

  test('plain Enter is not: it opens the highlighted row, or submits the box', () => {
    expect(isAskShortcut(plain)).toBe(false);
  });

  test('another key, another modifier beside it, a held key repeating or an IME’s confirming Enter is not', () => {
    expect(isAskShortcut({ ...cmd, key: 'k' })).toBe(false);
    expect(isAskShortcut({ ...cmd, shiftKey: true })).toBe(false);
    expect(isAskShortcut({ ...ctrl, altKey: true })).toBe(false);
    expect(isAskShortcut({ ...cmd, repeat: true })).toBe(false);
    expect(isAskShortcut({ ...ctrl, nativeEvent: { isComposing: true } })).toBe(
      false,
    );
  });

  /** What a press in the box did: how often the browser's own action was stopped, and how often the text was asked. */
  const press = (keys: typeof plain, offered = true) => {
    let prevented = 0;
    let asked = 0;
    shortcutPress(
      { ...keys, preventDefault: () => prevented++ },
      offered ? () => asked++ : undefined,
    );
    return { prevented, asked };
  };

  test('pressed where the arrow is offered, it asks once and never submits the box as Enter would', () => {
    expect(press(cmd)).toEqual({ prevented: 1, asked: 1 });
    expect(press(ctrl)).toEqual({ prevented: 1, asked: 1 });
  });

  test('pressed with no arrow offered, it asks nothing and still is not a plain Enter', () => {
    expect(press(cmd, false)).toEqual({ prevented: 1, asked: 0 });
  });

  test('plain Enter and every other key pass untouched', () => {
    expect(press(plain)).toEqual({ prevented: 0, asked: 0 });
    expect(press({ ...cmd, key: 'k' })).toEqual({ prevented: 0, asked: 0 });
  });
});

describe('boxBlur', () => {
  // One of the box's own controls, and something outside it.
  const arrow = {} as unknown as Node;
  const outside = {} as unknown as Node;
  const box = { contains: (node: Node | null) => node === arrow };
  /** How often the box was left by a blur that took the focus to `to`. */
  const left = (to: Node | null) => {
    let times = 0;
    boxBlur({ currentTarget: box, relatedTarget: to }, () => times++);
    return times;
  };

  test('Tab from the text to the arrow stays in the box: a pinned box is not closed under the arrow', () => {
    expect(left(arrow)).toBe(0);
  });

  test('the focus going outside the box, or nowhere, leaves it', () => {
    expect(left(outside)).toBe(1);
    expect(left(null)).toBe(1);
  });

  test('a box with nobody to tell is left quietly', () => {
    expect(() =>
      boxBlur({ currentTarget: box, relatedTarget: null }),
    ).not.toThrow();
  });
});

describe('arrowPress', () => {
  /** What a press did, in order. */
  const press = (held: boolean, asks = true) => {
    const did: string[] = [];
    arrowPress({
      held,
      focusBox: () => did.push('focus'),
      ...(asks ? { ask: () => did.push('ask') } : {}),
    });
    return did;
  };

  test('pressed by keyboard the arrow holds the focus: the box takes it back first, then the text is asked', () => {
    expect(press(true)).toEqual(['focus', 'ask']);
  });

  test('clicked or tapped the arrow never held the focus: the text is asked and the focus is left alone, so a phone’s keyboard stays down', () => {
    expect(press(false)).toEqual(['ask']);
  });

  test('an arrow with nobody to ask still hands the focus back', () => {
    expect(press(true, false)).toEqual(['focus']);
    expect(press(false, false)).toEqual([]);
  });
});

describe('keepEnter', () => {
  test('Enter on a control of the question’s own goes no further, so the listing never opens its highlighted row for it; any other key passes', () => {
    let stopped = 0;
    keepEnter({ key: 'Enter', stopPropagation: () => stopped++ });
    expect(stopped).toBe(1);
    keepEnter({ key: 'ArrowDown', stopPropagation: () => stopped++ });
    keepEnter({ key: ' ', stopPropagation: () => stopped++ });
    expect(stopped).toBe(1);
  });

  test('Enter with ⌘ or Ctrl passes: on the arrow or the clear button it must reach the box, which asks by it', () => {
    let stopped = 0;
    const stopPropagation = () => stopped++;
    keepEnter({ key: 'Enter', metaKey: true, stopPropagation });
    keepEnter({ key: 'Enter', ctrlKey: true, stopPropagation });
    expect(stopped).toBe(0);
    // And the box asks by the very press the guard let through.
    let asked = 0;
    const press = {
      key: 'Enter',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    };
    keepEnter({ ...press, stopPropagation });
    shortcutPress({ ...press, preventDefault: () => {} }, () => asked++);
    expect({ stopped, asked }).toEqual({ stopped: 0, asked: 1 });
  });
});
