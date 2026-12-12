/**
 * The legal designation a company's name ends with ("Limited", "PLC",
 * "C.I.C."), in every form the registers write it. One list, read two ways:
 * the matcher compares names without it, and the place guard asks whether a
 * name carries one at all. Pure, no I/O.
 */

/** The kind of body a designation names. */
export type DesignationKind =
  | 'limited'
  | 'plc'
  | 'llp'
  | 'cic'
  | 'limited_partnership'
  | 'unlimited';

/** One written form of a designation. */
type Form = {
  kind: DesignationKind;
  /** The form as a pattern, matched without regard to case. */
  pattern: string;
  /** Also an ordinary word or a club's initials, so names are compared with it left on. */
  kept?: true;
};

const FORMS: readonly Form[] = [
  { kind: 'limited', pattern: 'LIMITED' },
  { kind: 'limited', pattern: 'LTD' },
  { kind: 'limited', pattern: 'L\\.T\\.D' },
  { kind: 'limited', pattern: 'CYFYNGEDIG' },
  { kind: 'limited', pattern: 'CYF' },
  { kind: 'plc', pattern: 'PUBLIC\\s+LIMITED\\s+COMPANY' },
  { kind: 'plc', pattern: 'PLC' },
  { kind: 'plc', pattern: 'P\\.L\\.C' },
  { kind: 'plc', pattern: 'CCC', kept: true },
  { kind: 'llp', pattern: 'LIMITED\\s+LIABILITY\\s+PARTNERSHIP' },
  { kind: 'llp', pattern: 'LLP' },
  { kind: 'llp', pattern: 'L\\.L\\.P' },
  { kind: 'cic', pattern: 'COMMUNITY\\s+INTEREST\\s+COMPANY' },
  { kind: 'cic', pattern: 'CIC' },
  { kind: 'cic', pattern: 'C\\.I\\.C' },
  {
    kind: 'limited_partnership',
    pattern: 'LIMITED\\s+PARTNERSHIP',
    kept: true,
  },
  { kind: 'limited_partnership', pattern: 'LP', kept: true },
  { kind: 'unlimited', pattern: 'UNLIMITED', kept: true },
];

/** The forms names are compared without. */
const COMPARED = FORMS.filter((form) => !form.kept);

/** The given forms as one alternation. */
function anyOf(forms: readonly Form[]): string {
  return forms.map((form) => form.pattern).join('|');
}

/** Whether a form is written as initials with periods. */
function isDotted(form: Form): boolean {
  return form.pattern.includes('\\.');
}

/**
 * Forms at the end of a name, where a comma, period or bracket may join them
 * ("Leaf.fm, ltd", "Livewell Southwest (CIC)"). Initials stand apart from
 * what precedes them, so they are never cut out of longer ones ("R.L.L.P.").
 */
function looseEnd(forms: readonly Form[]): string {
  const words = forms.filter((form) => !isDotted(form));
  const initials = forms.filter(isDotted);
  const ends = [
    ...(words.length > 0 ? [`[\\s,.(]+(?:${anyOf(words)})`] : []),
    ...(initials.length > 0 ? [`[\\s,.(]*[\\s,(](?:${anyOf(initials)})`] : []),
  ];
  return `(?:${ends.join('|')})[.,\\s]*\\)?[.,\\s]*$`;
}

/** The designation ending a name as a word of its own, in a form names are compared without. */
export const DESIGNATION_END = new RegExp(
  `\\s+(?:${anyOf(COMPARED)})\\.?\\s*$`,
  'i',
);

/** The same, where punctuation or a bracket joins the designation to the name. */
export const DESIGNATION_END_LOOSE = new RegExp(looseEnd(COMPARED), 'i');

/** A name without the designation that ends it, whatever the width of its letters. */
export function withoutDesignation(name: string): string {
  // NFKC keeps an accented letter whole, as the company's own name holds it.
  return name.normalize('NFKC').replace(DESIGNATION_END_LOOSE, '');
}

/** A name as the squash key folds it, so a reader here sees the letters that key compares. */
function folded(name: string): string {
  return name.normalize('NFKD');
}

const ANY_FORM_END = new RegExp(
  `\\b(?:${anyOf(FORMS)})[.,\\s]*\\)?[.,\\s]*$`,
  'i',
);

/** Whether a name ends with a designation in any form, a closing bracket or stray punctuation after it allowed. */
export function endsWithDesignation(name: string): boolean {
  return ANY_FORM_END.test(folded(name));
}

const KIND_ENDS: readonly { kind: DesignationKind; end: RegExp }[] =
  COMPARED.map((form) => ({
    kind: form.kind,
    end: new RegExp(looseEnd([form]), 'i'),
  }));

/** The kind of body a name's designation names; null when it ends with none that names are compared without. */
export function designationKind(name: string): DesignationKind | null {
  const read = folded(name);
  let found: { kind: DesignationKind; at: number } | null = null;
  for (const { kind, end } of KIND_ENDS) {
    const at = read.search(end);
    // The form starting earliest is the whole designation: "Limited Liability Partnership", not its last word.
    if (at !== -1 && (found === null || at < found.at)) found = { kind, at };
  }
  return found?.kind ?? null;
}

/**
 * Whether a register name and a company's name, as Companies House holds it,
 * can be one body's. A register name that states no kind fits any company.
 * One that states a kind needs a company of that kind; a company whose name
 * states none fits only "Limited", the one designation a registered name may
 * leave off. "Spectra C.I.C." is not the charity registered as "SPECTRA".
 */
export function nameSameKind(register: string, company: string): boolean {
  const stated = designationKind(register);
  if (stated === null) return true;
  const kind = designationKind(company);
  return kind === null ? stated === 'limited' : kind === stated;
}
