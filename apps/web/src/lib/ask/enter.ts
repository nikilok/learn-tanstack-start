// Enter in the search box before the box offers to ask: the name search is
// still settling, and the press means "ask this if nothing is found by
// name". Pure; the route keeps the remembered text in a ref.

/** The text to remember from a press while its name search is still to settle (running, or the URL behind the box), or null when there is nothing to wait for: the search has settled, an ask is already running, or the box is empty. */
export function enterIntent(
  typed: string,
  {
    search,
    loading,
    asking,
  }: { search: string; loading: boolean; asking: boolean },
): string | null {
  const text = typed.trim();
  if (!text || asking) return null;
  return loading || search.trim() !== text ? text : null;
}

/** What becomes of a remembered press as the search moves: `ask` once the box offers for that text, `drop` once the box's text moved on or its search settled with no offer, `hold` while the URL lags the box or the search runs. */
export function settleEnterIntent(
  intent: string,
  {
    typed,
    search,
    eligible,
    loading,
  }: { typed: string; search: string; eligible: boolean; loading: boolean },
): 'ask' | 'drop' | 'hold' {
  if (typed.trim() !== intent) return 'drop';
  if (search.trim() !== intent) return 'hold';
  if (eligible) return 'ask';
  return loading ? 'hold' : 'drop';
}

/** Whether the offer stands for the text in the box: the box offers for the committed text, whose name search settled empty, so text typed since waits for its own search (enterIntent). */
export function offerStands(
  typed: string,
  { search, eligible }: { search: string; eligible: boolean },
): boolean {
  return eligible && typed.trim() === search.trim();
}

/** Whether the listing takes Enter at all: where a keyboard drives it, and only while its rows are for the text the box shows. `typed` is the box's own text at the press and `search` the text the listing is for (`boxShows`, lib/ask/session). Typed on since, or left behind by a Back under a focused box, the rows are another text's, and Enter is the box's. */
export function listTakesEnter({
  keyboard,
  typed,
  search,
}: {
  keyboard: boolean;
  typed: string;
  search: string;
}): boolean {
  return keyboard && typed.trim() === search.trim();
}

/** Whether the listing opens its highlighted row on Enter: only where a keyboard drives the list. A touch keyboard's Enter is the box's alone, to submit. */
export function enterOpensRow(highlighted: number, keyboard: boolean): boolean {
  return keyboard && highlighted >= 0;
}

/** A submit of the box (Enter, or a phone keyboard's search key): kept from loading a page, and handed on as the press. */
export function submitPress(
  event: { preventDefault: () => void },
  onEnter?: () => void,
): void {
  event.preventDefault();
  onEnter?.();
}

/** What a key press carries, as the ask shortcut reads it. */
type KeyPress = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  nativeEvent?: { isComposing?: boolean };
};

/** Whether a key press is the ask shortcut: Enter with ⌘ or Ctrl and no other modifier. A held key repeating is not, nor an IME's confirming Enter. */
export function isAskShortcut(press: KeyPress): boolean {
  return (
    press.key === 'Enter' &&
    (press.metaKey || press.ctrlKey) &&
    !press.altKey &&
    !press.shiftKey &&
    !press.repeat &&
    !press.nativeEvent?.isComposing
  );
}

/** The ask shortcut pressed in the box: never the box's own submit, which is plain Enter's, and the text is asked where the arrow is offered (`ask`). Any other key passes. */
export function shortcutPress(
  press: KeyPress & { preventDefault: () => void },
  ask?: () => void,
): void {
  if (!isAskShortcut(press)) return;
  press.preventDefault();
  ask?.();
}

/** A blur inside the box: the box is left only when the focus goes outside it, so a move between its own controls (the text, the arrow, the clear button) keeps a pinned box open. */
export function boxBlur(
  event: {
    currentTarget: { contains: (node: Node | null) => boolean };
    relatedTarget: EventTarget | null;
  },
  onLeave?: () => void,
): void {
  if (!event.currentTarget.contains(event.relatedTarget as Node | null))
    onLeave?.();
}

/** The box's arrow pressed: the text is asked, the box taking the focus back first when the arrow held it (`held`: pressed by keyboard, and the arrow is about to go). A click or a tap never gives the arrow the focus, so neither moves it: a phone's keyboard stays down. */
export function arrowPress({
  held,
  focusBox,
  ask,
}: {
  held: boolean;
  focusBox: () => void;
  ask?: () => void;
}): void {
  if (held) focusBox();
  ask?.();
}

/** Keeps Enter pressed on a control of the question's own (its link, a chip's button) from the listing, whose window handler would open the highlighted row in its place (hooks/useResultsKeyboardNav). Enter with ⌘ or Ctrl passes: the listing leaves it alone, and the box reads it as its ask shortcut. */
export function keepEnter(event: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  stopPropagation: () => void;
}): void {
  if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey)
    event.stopPropagation();
}
