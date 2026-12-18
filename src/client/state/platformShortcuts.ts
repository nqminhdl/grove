export type ShortcutPlatform = 'mac' | 'win';

export interface NavigatorPlatformHint {
  platform?: string;
  userAgent?: string;
  userAgentData?: {
    platform?: string;
  };
}

export interface ShortcutItem {
  category: 'Mindmap & Canvas' | 'Edit & Clipboard' | 'View & Zoom';
  keys: string;
  description: string;
}

/**
 * Detects whether the current runtime uses Apple (macOS/iOS) modifier conventions (`⌘`)
 * or standard `Ctrl` conventions (`Windows` / `Linux`), aligned with `@plait/core`.
 */
export function detectShortcutPlatform(nav?: NavigatorPlatformHint): ShortcutPlatform {
  const target: NavigatorPlatformHint | undefined =
    nav ?? (typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorPlatformHint) : undefined);
  if (target === undefined) {
    return 'win';
  }

  const uaPlatform = target.userAgentData?.platform ?? '';
  if (/mac|darwin|ios/i.test(uaPlatform)) {
    return 'mac';
  }

  const platform = target.platform ?? '';
  if (/mac|iphone|ipad|ipod/i.test(platform)) {
    return 'mac';
  }

  const userAgent = target.userAgent ?? '';
  if (/mac os x|macintosh/i.test(userAgent)) {
    return 'mac';
  }

  return 'win';
}

export function getPlatformLabel(platform: ShortcutPlatform): string {
  return platform === 'mac' ? 'macOS' : 'Windows / Linux';
}

/** Returns verified canvas and mindmap keyboard shortcuts formatted for the requested OS. */
export function getShortcutsForPlatform(platform: ShortcutPlatform): readonly ShortcutItem[] {
  const isMac = platform === 'mac';
  const mod = isMac ? '⌘' : 'Ctrl +';
  const sep = isMac ? ' ' : ' ';
  const enter = isMac ? 'Return' : 'Enter';
  const del = isMac ? 'Delete ⌫' : 'Delete / Backspace';
  const undo = isMac ? '⌘ Z' : 'Ctrl + Z';
  const redo = isMac ? '⇧ ⌘ Z' : 'Ctrl + Shift + Z';
  const fit = isMac ? '⌘ ⇧ +' : 'Ctrl + Shift +';
  const zoomCombo = isMac ? '⌘ = / ⌘ - / ⌘ 0' : 'Ctrl + = / - / 0';
  const wheelNote = isMac
    ? 'Zoom in / out smoothly (or Pinch on Trackpad)'
    : 'Zoom in / out smoothly';

  return [
    {
      category: 'Mindmap & Canvas',
      keys: 'Tab',
      description: 'Insert child mindmap node under selected node',
    },
    {
      category: 'Mindmap & Canvas',
      keys: enter,
      description: 'Insert sibling mindmap node (or confirm text edit)',
    },
    {
      category: 'Mindmap & Canvas',
      keys: isMac ? '⇧ Return' : 'Shift + Enter',
      description: 'Insert line break inside node/shape text',
    },
    {
      category: 'Mindmap & Canvas',
      keys: `${mod}${sep}/`.trim(),
      description: 'Collapse or expand selected branch children',
    },
    {
      category: 'Mindmap & Canvas',
      keys: 'Double-Click / Space',
      description: 'Edit node/shape text or Hold Space + Drag to pan',
    },
    {
      category: 'Mindmap & Canvas',
      keys: 'Esc',
      description: 'Return active drawing tool to Select pointer',
    },
    {
      category: 'Edit & Clipboard',
      keys: isMac ? '⌘ C / ⌘ X / ⌘ V' : 'Ctrl + C / X / V',
      description: 'Copy, cut, or paste sanitized text, nodes, or PNG/JPEG/WebP images',
    },
    {
      category: 'Edit & Clipboard',
      keys: `${mod}${sep}D`.trim(),
      description: 'Duplicate selected elements',
    },
    {
      category: 'Edit & Clipboard',
      keys: `${mod}${sep}A`.trim(),
      description: 'Select all board elements',
    },
    {
      category: 'Edit & Clipboard',
      keys: `${undo}  ·  ${redo}`,
      description: 'Undo / Redo (up to 100 steps per session)',
    },
    {
      category: 'Edit & Clipboard',
      keys: del,
      description: 'Delete selected nodes, shapes, arrows, images, or strokes',
    },
    {
      category: 'View & Zoom',
      keys: isMac ? '⌘ + Scroll / Pinch' : 'Ctrl + Scroll',
      description: wheelNote,
    },
    {
      category: 'View & Zoom',
      keys: zoomCombo,
      description: 'Zoom in, zoom out, or reset zoom to 100% (cursor over canvas)',
    },
    {
      category: 'View & Zoom',
      keys: fit,
      description: 'Fit entire mindmap/whiteboard inside viewport',
    },
  ];
}
