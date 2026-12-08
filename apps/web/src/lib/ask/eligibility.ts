// When a typed search may be asked as a question: by the box's arrow from
// three words, whatever its name search found, and by Enter only after that
// search has come back empty.

/** A search shorter than this is never asked: one or two words are a name that is not on the register, not a description. */
export const MIN_ASK_WORDS = 3;

/** The longest text a search is planned for, in code points; the server refuses more, so the box never offers it. */
export const MAX_QUESTION_CHARS = 300;

/** The words in a search, as the floor counts them. */
export function askWordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Whether `text` only adds to a prefix the offer stood on. Its own name
 * search still runs (a word added can lift a fuzzy match over the line: the
 * similarity is over the whole string, not its prefix), but the offer stays
 * up while it does, so the box never flickers for a word added to an empty
 * text.
 */
export function extendsEmptyPrefix(
  text: string,
  prefix: string | null,
): boolean {
  return (
    prefix !== null && text.length > prefix.length && text.startsWith(prefix)
  );
}

/** Whether `text` is one the box can ask: at the word floor and within the length cap, in code points as the server counts them. */
export function askableText(text: string): boolean {
  return (
    askWordCount(text) >= MIN_ASK_WORDS &&
    [...text].length <= MAX_QUESTION_CHARS
  );
}

/** Whether the box shows its arrow for `text`: one that can be asked, whatever its name search found or has yet to find. `ready` says the offer can be taken (access known open, or a device able to mint a token); the /download preview never asks. */
export function arrowOffered({
  text,
  ready,
  preview,
}: {
  text: string;
  ready: boolean;
  preview: boolean;
}): boolean {
  return ready && !preview && askableText(text);
}

/** Whether Enter asks the text: the arrow's rule, and the name search's settled verdict on exactly this `text` that nothing matched it (`confirmedEmpty`). With rows by name, Enter opens the highlighted one. */
export function askEligible({
  confirmedEmpty,
  text,
  ready,
  preview,
}: {
  confirmedEmpty: boolean;
  text: string;
  ready: boolean;
  preview: boolean;
}): boolean {
  return confirmedEmpty && arrowOffered({ text, ready, preview });
}
