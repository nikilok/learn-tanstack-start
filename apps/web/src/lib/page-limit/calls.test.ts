import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A data call's file, as written. */
const source = (file: string) =>
  readFileSync(join(import.meta.dir, '../../api', file), 'utf8');

/** Where each step first stands in a file; -1 for one that is not there. */
const places = (text: string, steps: string[]) =>
  steps.map((step) => text.indexOf(step));

/** The company route, as written. */
const route = () =>
  readFileSync(join(import.meta.dir, '../../routes/company.$slug.tsx'), 'utf8');

/** One function of the company route, from its declaration to the brace that closes it at the start of a line; empty for one that is not there. */
function routeFunction(name: string): string {
  const text = route();
  const start = text.indexOf(`function ${name}(`);
  if (start === -1) return '';
  const end = text.indexOf('\n}\n', start);
  return text.slice(start, end === -1 ? undefined : end);
}

describe('the calls that count a view', () => {
  test('the extras call counts one past its token, its list and the browser check, and reads nothing before the count', () => {
    const handler = source('companyExtras.ts');
    const order = places(handler, [
      "if (!tokenMatches(data.token, data.key)) return { status: 'denied' };",
      "if (await isSuspended(data.key)) return { status: 'denied' };",
      "if (!(await ownerOrBrowser('extras'))) return { status: 'denied' };",
      "if ((await admitRequestView('extras')).status === 'limited')",
      'db.execute(companyPageRowsSql(data.slug))',
    ]);
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test('a full document reads the page directly: only the browser’s half goes through the count, so only there is the limit thrown', () => {
    const file = source('companyPage.ts');
    const server = file.indexOf('.server(async (slug: string)');
    const client = file.indexOf('.client(');
    expect(server).toBeGreaterThan(-1);
    expect(client).toBeGreaterThan(server);
    const serverHalf = file.slice(server, client);
    expect(serverHalf).toContain('await loadCompanyPage(slug)');
    for (const counted of ['getCompanyPage(', 'pageOf(', 'admitRequestView('])
      expect(serverHalf).not.toContain(counted);
    expect(file.slice(client)).toContain(
      'pageOf(await getCompanyPage({ data: { slug } }))',
    );
  });

  test('the page, and the screen that stands in for it past the limit, each note a view by the one hook', () => {
    for (const name of ['CompanyDetail', 'CompanyLimited'])
      expect(routeFunction(name)).toContain('useCompanyView(slug);');
    // The frame while a page loads, and the choice between the two screens, note none.
    for (const name of ['CompanyPending', 'CompanyError']) {
      expect(routeFunction(name)).not.toBe('');
      expect(routeFunction(name)).not.toContain('useCompanyView(');
    }
    expect(route()).not.toContain('noteCompanyView');
  });

  test('the page’s query and its extras’ are both kept for the window, so a return to a page read makes neither call', () => {
    const page = source('companyPage.ts');
    const pageOptions = page.slice(
      page.indexOf('export const companyPageQueryOptions'),
    );
    expect(pageOptions).toContain('...companyPageCache(slug),');
    const extras = source('companyExtras.ts');
    const extrasOptions = extras.slice(
      extras.indexOf('export const companyExtrasQueryOptions'),
    );
    expect(extrasOptions).toContain('...companyExtrasCache(),');
    // Neither half of the cache is set a second time beside it, where it would win.
    expect(extrasOptions).not.toContain('staleTime:');
    expect(extrasOptions).not.toContain('gcTime:');
  });

  test('each call counts once, as its own kind, and the extras’ mint counts nothing', () => {
    expect(
      source('companyExtras.ts').match(/admitRequestView\([^)]*\)/g),
    ).toEqual(["admitRequestView('extras')"]);
    expect(
      source('companyPage.ts').match(/admitRequestView\([^)]*\)/g),
    ).toEqual(["admitRequestView('page')"]);
  });
});
