// The company view ping's one rule, apart from React and the DOM: hooks/useCompanyView.ts holds a
// noter for each mounted page, and beacons.ts sends what it notes.

/**
 * Notes a view once for each company a page shows in turn: a repeat of the slug just noted is the
 * same visit, and a slug come back to is a new one.
 */
export function createViewNoter(note: () => void): (slug: string) => void {
  let last: string | null = null;
  return (slug) => {
    if (slug === last) return;
    last = slug;
    note();
  };
}
