import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CHECKED_CALLS } from './browser-check';
import { BROWSER_CHECK_LEVEL } from './browser-check-config';
import {
  type BrowserCheck,
  browserVerdict,
  enforcing,
  fromBrowser,
  localVerdict,
  loggedVerdict,
  ownerOrBrowser,
  pageAllowed,
} from './browser-check.server';

// Passing `undefined` for the verdict or the enforcement takes the default, which reads
// these variables: cleared for every test, so a value set for a local run cannot change
// what they see, and restored after.
const VERDICT_ENV = 'BROWSER_CHECK_LOCAL_VERDICT';
const ENFORCE_ENV = 'BROWSER_CHECK_ENFORCE';
const saved = {
  [VERDICT_ENV]: process.env[VERDICT_ENV],
  [ENFORCE_ENV]: process.env[ENFORCE_ENV],
};
let logged: ReturnType<typeof spyOn>;
beforeEach(() => {
  delete process.env[VERDICT_ENV];
  delete process.env[ENFORCE_ENV];
  logged = spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  logged.mockRestore();
  for (const [name, value] of Object.entries(saved))
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});

/** A check answering with a fixed verdict, recording what it was asked. */
function answering(isBot: boolean, isVerifiedBot = false) {
  const asked: unknown[] = [];
  const check = (async (options?: unknown) => {
    asked.push(options);
    return { isHuman: !isBot, isBot, isVerifiedBot, bypassed: false };
  }) as BrowserCheck;
  return { check, asked };
}

/** What the check's verdicts were logged as. */
const said = () => logged.mock.calls.map((c: unknown[]) => String(c[0]));

describe('fromBrowser', () => {
  test('enforced: a person is let through, and an automated client is not', async () => {
    expect(await fromBrowser(answering(false).check, undefined, true)).toBe(
      true,
    );
    expect(await fromBrowser(answering(true).check, undefined, true)).toBe(
      false,
    );
    expect(said()).toEqual([
      '[extras] browser check: person',
      '[extras] browser check: automated',
    ]);
  });

  test("a company page's data call says its verdicts under its own tag", async () => {
    expect(
      await fromBrowser(answering(true).check, undefined, true, 'page'),
    ).toBe(false);
    expect(said()).toEqual(['[page] browser check: automated']);
  });

  test('enforced: a verified crawler is refused like any automated client', async () => {
    expect(
      await fromBrowser(answering(true, true).check, undefined, true),
    ).toBe(false);
    expect(said()).toEqual(['[extras] browser check: verified crawler']);
  });

  test('not enforced: an automated client is let through, and the verdict is said all the same', async () => {
    expect(await fromBrowser(answering(true).check, undefined, false)).toBe(
      true,
    );
    expect(said()).toEqual([
      '[extras] browser check: automated (not enforced)',
    ]);
  });

  test('every check is asked at the shared level; a local verdict rides it as the development override', async () => {
    const asked = answering(false);
    await fromBrowser(asked.check, 'BAD-BOT', true);
    await fromBrowser(asked.check, undefined, true);
    expect(asked.asked).toEqual([
      {
        advancedOptions: { checkLevel: BROWSER_CHECK_LEVEL },
        developmentOptions: { bypass: 'BAD-BOT' },
      },
      { advancedOptions: { checkLevel: BROWSER_CHECK_LEVEL } },
    ]);
  });

  test("the level the server asks for is the one the client's protected calls name", () => {
    expect(BROWSER_CHECK_LEVEL).toBe('deepAnalysis');
    expect(
      CHECKED_CALLS.every(
        (c) => c.advancedOptions.checkLevel === BROWSER_CHECK_LEVEL,
      ),
    ).toBe(true);
  });

  test('a check that fails lets the request through, and says so', async () => {
    const failed = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failing = (async () => {
        throw new Error('service unreachable');
      }) as BrowserCheck;
      expect(await fromBrowser(failing, undefined, true)).toBe(true);
      expect(failed).toHaveBeenCalledTimes(1);
      expect(String(failed.mock.calls[0]?.[1])).toContain(
        'service unreachable',
      );
    } finally {
      failed.mockRestore();
    }
  });

  test('by default the verdict and the enforcement are read from the environment', async () => {
    process.env[VERDICT_ENV] = 'BAD-BOT';
    process.env[ENFORCE_ENV] = '1';
    const asked = answering(true);
    expect(await fromBrowser(asked.check)).toBe(false);
    expect(asked.asked).toEqual([
      {
        advancedOptions: { checkLevel: BROWSER_CHECK_LEVEL },
        developmentOptions: { bypass: 'BAD-BOT' },
      },
    ]);
    // Unset, nothing is enforced.
    delete process.env[ENFORCE_ENV];
    expect(await fromBrowser(answering(true).check)).toBe(true);
  });
});

describe('browserVerdict', () => {
  test('a check that does not answer in time has failed: the request is not held on it', async () => {
    const failed = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const silent = (() => new Promise(() => {})) as BrowserCheck;
      expect(await browserVerdict('page', silent, undefined, 20)).toBe(
        'unchecked',
      );
      expect(String(failed.mock.calls[0]?.[0])).toBe(
        '[page] browser check failed:',
      );
    } finally {
      failed.mockRestore();
    }
  });

  test('a check that answers in time is its verdict', async () => {
    expect(await browserVerdict('page', answering(true).check)).toBe(
      'automated',
    );
    expect(await browserVerdict('page', answering(false).check)).toBe('person');
  });
});

describe('loggedVerdict', () => {
  test('is the verdict itself, said under its tag, whatever is enforced', async () => {
    process.env[ENFORCE_ENV] = '1';
    expect(await loggedVerdict('ask', answering(false).check)).toBe('person');
    delete process.env[ENFORCE_ENV];
    expect(await loggedVerdict('ask', answering(true).check)).toBe('automated');
    expect(await loggedVerdict('ask', answering(true, true).check)).toBe(
      'verified crawler',
    );
    expect(said()).toEqual([
      '[ask] browser check: person',
      '[ask] browser check: automated',
      '[ask] browser check: verified crawler',
    ]);
  });

  test('a check that fails is unchecked: the caller decides what that means, and the failure is said once', async () => {
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failing = (async () => {
        throw new Error('service unreachable');
      }) as BrowserCheck;
      expect(await loggedVerdict('ask', failing)).toBe('unchecked');
      expect(errors).toHaveBeenCalledTimes(1);
      expect(String(errors.mock.calls[0]?.[0])).toBe(
        '[ask] browser check failed:',
      );
      expect(said()).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  test('a local verdict rides it as the development override', async () => {
    const { check, asked } = answering(true);
    await loggedVerdict('ask', check, 'BAD-BOT');
    expect(asked).toEqual([
      {
        advancedOptions: { checkLevel: BROWSER_CHECK_LEVEL },
        developmentOptions: { bypass: 'BAD-BOT' },
      },
    ]);
  });
});

describe('ownerOrBrowser', () => {
  const owner = async () => true;
  const anyone = async () => false;

  test("the owner's request is let through without asking the check", async () => {
    const asked = answering(true);
    expect(
      await ownerOrBrowser('page', {
        owner,
        check: asked.check,
        enforce: true,
      }),
    ).toBe(true);
    expect(asked.asked).toEqual([]);
    expect(said()).toEqual([]);
  });

  test("anyone else's is the check's to answer, under its tag", async () => {
    expect(
      await ownerOrBrowser('page', {
        owner: anyone,
        check: answering(true).check,
        enforce: true,
      }),
    ).toBe(false);
    expect(
      await ownerOrBrowser('extras', {
        owner: anyone,
        check: answering(false).check,
        enforce: true,
      }),
    ).toBe(true);
    expect(said()).toEqual([
      '[page] browser check: automated',
      '[extras] browser check: person',
    ]);
  });

  test('by default, refusal follows BROWSER_CHECK_ENFORCE', async () => {
    process.env[ENFORCE_ENV] = '1';
    expect(
      await ownerOrBrowser('extras', {
        owner: anyone,
        check: answering(true).check,
      }),
    ).toBe(false);
    delete process.env[ENFORCE_ENV];
    expect(
      await ownerOrBrowser('extras', {
        owner: anyone,
        check: answering(true).check,
      }),
    ).toBe(true);
  });
});

describe('pageAllowed', () => {
  const anyone = async () => false;
  const automated = () => answering(true).check;

  test('a call the check names automated is refused only while company pages and the check are both enforced', async () => {
    process.env[ENFORCE_ENV] = '1';
    expect(
      await pageAllowed({ owner: anyone, check: automated(), mode: 'enforce' }),
    ).toBe(false);
    for (const mode of ['observe', null] as const)
      expect(
        await pageAllowed({ owner: anyone, check: automated(), mode }),
      ).toBe(true);
    delete process.env[ENFORCE_ENV];
    expect(
      await pageAllowed({ owner: anyone, check: automated(), mode: 'enforce' }),
    ).toBe(true);
  });

  test('off, the check is not asked at all; in observe it is, and refuses nobody', async () => {
    process.env[ENFORCE_ENV] = '1';
    const off = answering(true);
    expect(
      await pageAllowed({ owner: anyone, check: off.check, mode: null }),
    ).toBe(true);
    expect(off.asked).toEqual([]);
    const observed = answering(true);
    expect(
      await pageAllowed({
        owner: anyone,
        check: observed.check,
        mode: 'observe',
      }),
    ).toBe(true);
    expect(observed.asked).toHaveLength(1);
  });

  test("the owner's call skips the check in every mode", async () => {
    const asked = answering(true);
    process.env[ENFORCE_ENV] = '1';
    expect(
      await pageAllowed({
        owner: async () => true,
        check: asked.check,
        mode: 'enforce',
      }),
    ).toBe(true);
    expect(asked.asked).toEqual([]);
  });

  test("the data call's handler is gated by it, then by the view's count, and reads nothing first", () => {
    const handler = readFileSync(
      join(import.meta.dir, '../../api/companyPage.ts'),
      'utf8',
    );
    expect(handler).toContain(
      "allowed: () => pageAllowed(),\n      admitted: () => admitRequestView('page'),\n      load: () => loadCompanyPage(slug),",
    );
    expect(handler.match(/loadCompanyPage\(slug\)/g)).toHaveLength(2);
  });
});

describe('localVerdict', () => {
  test('only a verdict BotID knows is asked for', () => {
    expect(localVerdict('BAD-BOT')).toBe('BAD-BOT');
    expect(localVerdict('HUMAN')).toBe('HUMAN');
    expect(localVerdict('GOOD-BOT')).toBe('GOOD-BOT');
    for (const value of [undefined, '', 'bad-bot', 'yes'])
      expect(localVerdict(value)).toBeUndefined();
  });

  test('by default the verdict is read from the environment', () => {
    process.env[VERDICT_ENV] = 'BAD-BOT';
    expect(localVerdict()).toBe('BAD-BOT');
  });
});

describe('enforcing', () => {
  test('only `1` enforces', () => {
    expect(enforcing('1')).toBe(true);
    for (const value of [undefined, '', '0', 'true', 'yes'])
      expect(enforcing(value)).toBe(false);
  });
});
