import { describe, expect, test } from 'bun:test';

import {
  getModifierLabel,
  getShortcutLabel,
  type Platform,
} from './usePlatform';

const PLATFORMS: Platform[] = [
  'mac',
  'windows',
  'linux',
  'chromeos',
  'unknown',
];

describe('getModifierLabel', () => {
  test('⌘ on a Mac, Ctrl everywhere else', () => {
    expect(getModifierLabel('mac')).toBe('⌘');
    for (const platform of PLATFORMS.filter((p) => p !== 'mac'))
      expect(getModifierLabel(platform)).toBe('Ctrl');
  });

  test('the modifier is the one the search shortcut’s label names', () => {
    for (const platform of PLATFORMS)
      expect(getShortcutLabel(platform)).toStartWith(
        getModifierLabel(platform),
      );
  });
});
