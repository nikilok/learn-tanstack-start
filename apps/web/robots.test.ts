import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The robots.txt the site serves, read from disk so an edit to it is what these tests check.
const ROBOTS = readFileSync(join(import.meta.dir, 'public/robots.txt'), 'utf8');

type Rule = { allow: boolean; path: string };
type Group = { agents: string[]; rules: Rule[] };

/**
 * robots.txt as RFC 9309 groups: consecutive `user-agent` lines share the rules beneath them, and a
 * `user-agent` after a rule opens a new group. Other records (`sitemap`, `content-signal`) belong to
 * no group and change nothing.
 */
function groupsOf(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let inRules = false;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const record = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(
      raw.replace(/#.*$/, '').trim(),
    );
    if (!record) continue;
    const field = (record[1] ?? '').toLowerCase();
    const value = (record[2] ?? '').trim();
    if (field === 'user-agent') {
      if (!current || inRules) {
        current = { agents: [], rules: [] };
        groups.push(current);
        inRules = false;
      }
      current.agents.push(value.toLowerCase());
    } else if ((field === 'allow' || field === 'disallow') && current) {
      inRules = true;
      // An empty value matches nothing.
      if (value) current.rules.push({ allow: field === 'allow', path: value });
    }
  }
  return groups;
}

/** Whether a rule's path matches: a prefix, where `*` matches any run and a final `$` ends it. */
function matches(rule: string, path: string): boolean {
  const anchored = rule.endsWith('$');
  const body = (anchored ? rule.slice(0, -1) : rule)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`).test(path);
}

/**
 * Whether `agent` may fetch `path`, as a crawler reads the file: the groups naming its product
 * token, case-insensitively, combined, or else the `*` group; then the longest matching rule wins,
 * and `allow` wins a tie.
 */
function allowed(text: string, agent: string, path: string): boolean {
  const groups = groupsOf(text);
  const token = agent.toLowerCase();
  const own = groups.filter((g) => g.agents.includes(token));
  const chosen =
    own.length > 0 ? own : groups.filter((g) => g.agents.includes('*'));
  const hits = chosen
    .flatMap((g) => g.rules)
    .filter((r) => matches(r.path, path));
  if (hits.length === 0) return true;
  const longest = Math.max(...hits.map((r) => r.path.length));
  return hits.some((r) => r.path.length === longest && r.allow);
}

const PATHS = ['/', '/company/tesco-plc', '/terms'];

describe('robots.txt', () => {
  test('search crawlers may fetch every page', () => {
    for (const agent of [
      'Googlebot',
      'Googlebot-Image',
      'Applebot',
      'Bingbot',
      'DuckDuckBot',
    ])
      for (const path of PATHS) expect(allowed(ROBOTS, agent, path)).toBe(true);
  });

  test('assistants and AI search may fetch every page', () => {
    for (const agent of [
      'Claude-User',
      'Claude-SearchBot',
      'ChatGPT-User',
      'OAI-SearchBot',
      'PerplexityBot',
    ])
      for (const path of PATHS) expect(allowed(ROBOTS, agent, path)).toBe(true);
  });

  test('AI training tokens and crawlers are refused the whole site', () => {
    for (const agent of [
      'Google-Extended',
      'Applebot-Extended',
      'GPTBot',
      'ClaudeBot',
      'CCBot',
    ])
      for (const path of PATHS)
        expect(allowed(ROBOTS, agent, path)).toBe(false);
  });
});

// The reader above decides what the tests on the real file mean, so it is checked on its own.
describe('robots.txt reader', () => {
  test('a disallow under * refuses an agent with no group of its own', () => {
    expect(
      allowed('User-agent: *\nDisallow: /', 'Googlebot', '/company/x'),
    ).toBe(false);
  });

  test("an agent's own group outranks *", () => {
    const text =
      'User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nAllow: /';
    expect(allowed(text, 'Googlebot', '/company/x')).toBe(false);
    expect(allowed(text, 'Bingbot', '/company/x')).toBe(true);
  });

  test('consecutive user-agent lines share one group, matched case-insensitively', () => {
    const text = 'User-agent: GPTBot\nuser-agent: googlebot\nDisallow: /';
    expect(allowed(text, 'Googlebot', '/')).toBe(false);
  });

  test('a token names its own group, never a longer one it begins', () => {
    const text =
      'User-agent: Applebot-Extended\nDisallow: /\n\nUser-agent: *\nAllow: /';
    expect(allowed(text, 'Applebot', '/')).toBe(true);
    expect(allowed(text, 'Applebot-Extended', '/')).toBe(false);
  });

  test('wildcards and the longest match', () => {
    expect(
      allowed('User-agent: *\nDisallow: /*', 'Googlebot', '/company/x'),
    ).toBe(false);
    expect(
      allowed(
        'User-agent: *\nDisallow: /\nAllow: /company/',
        'Googlebot',
        '/company/x',
      ),
    ).toBe(true);
    expect(
      allowed('User-agent: *\nDisallow: /terms$', 'Googlebot', '/terms/x'),
    ).toBe(true);
  });

  test('records outside a group do not split it', () => {
    const text =
      'User-agent: Googlebot\nSitemap: https://example.com/s.xml\nUser-agent: Bingbot\nDisallow: /';
    expect(allowed(text, 'Googlebot', '/')).toBe(false);
  });
});
