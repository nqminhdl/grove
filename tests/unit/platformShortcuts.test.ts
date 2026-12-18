import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  detectShortcutPlatform,
  getPlatformLabel,
  getShortcutsForPlatform,
  getToolbarActionShortcuts,
  resolveWorkspaceShortcutAction,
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

  it('returns OS-specific toolbar hover hints for tools, history, and zoom buttons', () => {
    const macHints = getToolbarActionShortcuts('mac');
    const winHints = getToolbarActionShortcuts('win');

    assert.equal(macHints.tools.selection.shortcut, 'V / Esc');
    assert.equal(macHints.tools.hand.shortcut, 'H / Space');
    assert.equal(macHints.tools.rectangle.shortcut, 'R');
    assert.equal(macHints.tools.ellipse.shortcut, 'O');
    assert.equal(macHints.tools.diamond.shortcut, 'D');
    assert.equal(macHints.tools.straight.shortcut, 'A');
    assert.equal(macHints.tools.text.shortcut, 'T');
    assert.equal(macHints.tools.freehand.shortcut, 'P');
    assert.equal(macHints.insertImage.shortcut, 'I');
    assert.equal(macHints.shortcuts.shortcut, '?');

    assert.equal(macHints.undo.shortcut, '⌘Z');
    assert.equal(macHints.redo.shortcut, '⇧⌘Z');
    assert.equal(macHints.zoomOut.shortcut, '⌘-');
    assert.equal(macHints.fitView.shortcut, '⌘⇧+');
    assert.equal(macHints.zoomIn.shortcut, '⌘=');

    assert.equal(winHints.undo.shortcut, 'Ctrl+Z');
    assert.equal(winHints.redo.shortcut, 'Ctrl+Shift+Z');
    assert.equal(winHints.zoomOut.shortcut, 'Ctrl+-');
    assert.equal(winHints.fitView.shortcut, 'Ctrl+Shift++');
    assert.equal(winHints.zoomIn.shortcut, 'Ctrl+=');
  });

  it('resolves workspace hotkeys safely without hijacking mindmap typing or inputs', () => {
    const idleContext = {
      isTextEditing: false,
      hasOpenDialog: false,
      isSingleMindSelected: false,
    };

    assert.deepEqual(
      resolveWorkspaceShortcutAction(
        { key: 'r', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false },
        'mac',
        idleContext,
      ),
      { type: 'selectTool', pointer: 'rectangle' },
    );
    assert.deepEqual(
      resolveWorkspaceShortcutAction(
        { key: '?', metaKey: false, ctrlKey: false, altKey: false, shiftKey: true },
        'win',
        idleContext,
      ),
      { type: 'openShortcuts' },
    );
    assert.deepEqual(
      resolveWorkspaceShortcutAction(
        { key: 'z', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        'mac',
        idleContext,
      ),
      { type: 'undo' },
    );
    assert.deepEqual(
      resolveWorkspaceShortcutAction(
        { key: 'Z', metaKey: false, ctrlKey: true, altKey: false, shiftKey: true },
        'win',
        idleContext,
      ),
      { type: 'redo' },
    );
    assert.deepEqual(
      resolveWorkspaceShortcutAction(
        { key: '+', code: 'Equal', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        'mac',
        idleContext,
      ),
      { type: 'fitView' },
    );

    // Single mindmap node selection keeps type-to-edit active for letters and '?'
    assert.equal(
      resolveWorkspaceShortcutAction(
        { key: 'r', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false },
        'mac',
        { ...idleContext, isSingleMindSelected: true },
      ),
      null,
    );
    assert.equal(
      resolveWorkspaceShortcutAction(
        { key: 'r', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false },
        'mac',
        { ...idleContext, isTextEditing: true },
      ),
      null,
    );
    assert.equal(
      resolveWorkspaceShortcutAction(
        { key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false },
        'mac',
        { ...idleContext, hasOpenDialog: true },
      ),
      null,
    );
  });
});
