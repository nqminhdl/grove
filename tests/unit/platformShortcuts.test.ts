import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectShortcutPlatform,
  getPlatformLabel,
  getShortcutsForPlatform,
} from '../../src/client/state/platformShortcuts.ts';

describe('Platform shortcut auto-detection', () => {
  it('detects macOS via userAgentData, platform, and userAgent', () => {
    assert.equal(detectShortcutPlatform({ userAgentData: { platform: 'macOS' } }), 'mac');
    assert.equal(detectShortcutPlatform({ platform: 'MacIntel' }), 'mac');
    assert.equal(
      detectShortcutPlatform({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }),
      'mac',
    );
    assert.equal(getPlatformLabel('mac'), 'macOS');
  });

  it('detects Windows/Linux and handles missing navigator safely', () => {
    assert.equal(detectShortcutPlatform({ platform: 'Win32', userAgentData: { platform: 'Windows' } }), 'win');
    assert.equal(detectShortcutPlatform({ platform: 'Linux x86_64', userAgent: 'X11; Linux x86_64' }), 'win');
    assert.equal(detectShortcutPlatform({}), 'win');
    assert.equal(getPlatformLabel('win'), 'Windows / Linux');
  });

  it('formats distinct native keys for macOS and Windows/Linux', () => {
    const macItems = getShortcutsForPlatform('mac');
    const winItems = getShortcutsForPlatform('win');
    assert.equal(macItems.length, winItems.length);
    assert.ok(macItems.some((s) => s.keys.includes('⌘') && s.keys.includes('⇧')));
    assert.ok(macItems.some((s) => s.keys === 'Return'));
    assert.ok(macItems.some((s) => s.keys.includes('Delete ⌫')));
    assert.ok(winItems.some((s) => s.keys.includes('Ctrl +')));
    assert.ok(winItems.some((s) => s.keys === 'Enter'));
    assert.ok(winItems.some((s) => s.keys.includes('Backspace')));
  });
});
