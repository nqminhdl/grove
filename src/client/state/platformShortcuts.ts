export type ShortcutPlatform = 'mac' | 'win';

export type WorkspaceShortcutPointer =
  | 'selection'
  | 'hand'
  | 'rectangle'
  | 'ellipse'
  | 'diamond'
  | 'straight'
  | 'text'
  | 'freehand';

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

export interface ToolbarActionHint {
  label: string;
  shortcut?: string;
  ariaKeyShortcuts?: string;
}

export interface ToolbarActionShortcutMap {
  tools: Record<WorkspaceShortcutPointer, ToolbarActionHint>;
  insertImage: ToolbarActionHint;
  undo: ToolbarActionHint;
  redo: ToolbarActionHint;
  zoomOut: ToolbarActionHint;
  fitView: ToolbarActionHint;
  zoomIn: ToolbarActionHint;
  shortcuts: ToolbarActionHint;
}

export type WorkspaceShortcutAction =
  | { type: 'selectTool'; pointer: WorkspaceShortcutPointer }
  | { type: 'insertImage' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'zoomIn' }
  | { type: 'zoomOut' }
  | { type: 'zoomReset' }
  | { type: 'fitView' }
  | { type: 'openShortcuts' }
  | { type: 'escape' };

export const SINGLE_KEY_TO_TOOL_POINTER: Readonly<Record<string, WorkspaceShortcutPointer>> = {
  v: 'selection',
  h: 'hand',
  r: 'rectangle',
  o: 'ellipse',
  d: 'diamond',
  a: 'straight',
  t: 'text',
  p: 'freehand',
};

const TOOL_HINTS: Record<WorkspaceShortcutPointer, ToolbarActionHint> = {
  selection: { label: 'Select', shortcut: 'V / Esc', ariaKeyShortcuts: 'V Escape' },
  hand: { label: 'Pan', shortcut: 'H / Space', ariaKeyShortcuts: 'H Space' },
  rectangle: { label: 'Rectangle', shortcut: 'R', ariaKeyShortcuts: 'R' },
  ellipse: { label: 'Ellipse', shortcut: 'O', ariaKeyShortcuts: 'O' },
  diamond: { label: 'Diamond', shortcut: 'D', ariaKeyShortcuts: 'D' },
  straight: { label: 'Arrow Connector', shortcut: 'A', ariaKeyShortcuts: 'A' },
  text: { label: 'Text Box', shortcut: 'T', ariaKeyShortcuts: 'T' },
  freehand: { label: 'Freehand Pen', shortcut: 'P', ariaKeyShortcuts: 'P' },
};

/** Returns toolbar hover labels and keyboard shortcut badges localized for the detected OS. */
export function getToolbarActionShortcuts(platform: ShortcutPlatform): ToolbarActionShortcutMap {
  const isMac = platform === 'mac';
  return {
    tools: TOOL_HINTS,
    insertImage: { label: 'Insert Image', shortcut: 'I', ariaKeyShortcuts: 'I' },
    undo: {
      label: 'Undo',
      shortcut: isMac ? '⌘Z' : 'Ctrl+Z',
      ariaKeyShortcuts: isMac ? 'Meta+Z' : 'Control+Z',
    },
    redo: {
      label: 'Redo',
      shortcut: isMac ? '⇧⌘Z' : 'Ctrl+Shift+Z',
      ariaKeyShortcuts: isMac ? 'Meta+Shift+Z' : 'Control+Shift+Z',
    },
    zoomOut: {
      label: 'Zoom Out',
      shortcut: isMac ? '⌘-' : 'Ctrl+-',
      ariaKeyShortcuts: isMac ? 'Meta+-' : 'Control+-',
    },
    fitView: {
      label: 'Fit Canvas',
      shortcut: isMac ? '⌘⇧+' : 'Ctrl+Shift++',
      ariaKeyShortcuts: isMac ? 'Meta+Shift+Plus' : 'Control+Shift+Plus',
    },
    zoomIn: {
      label: 'Zoom In',
      shortcut: isMac ? '⌘=' : 'Ctrl+=',
      ariaKeyShortcuts: isMac ? 'Meta+=' : 'Control+=',
    },
    shortcuts: { label: 'Keyboard Shortcuts', shortcut: '?', ariaKeyShortcuts: '?' },
  };
}

/** Checks whether the OS primary command modifier (`⌘` on macOS, `Ctrl` on Windows/Linux) is held. */
export function isPrimaryShortcutModifier(
  event: { metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  platform: ShortcutPlatform = detectShortcutPlatform(),
): boolean {
  if (event.altKey) {
    return false;
  }
  return platform === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/**
 * Maps a keyboard event to a workspace shortcut action when safe to trigger outside text editing.
 */
export function resolveWorkspaceShortcutAction(
  event: {
    key: string;
    code?: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    isComposing?: boolean;
    repeat?: boolean;
  },
  platform: ShortcutPlatform,
  context: {
    isTextEditing: boolean;
    hasOpenDialog: boolean;
    isSingleMindSelected: boolean;
  },
): WorkspaceShortcutAction | null {
  if (event.isComposing || context.hasOpenDialog || context.isTextEditing) {
    return null;
  }

  const lowerKey = event.key.toLowerCase();

  if (isPrimaryShortcutModifier(event, platform)) {
    if (lowerKey === 'z') {
      return event.shiftKey ? { type: 'redo' } : { type: 'undo' };
    }
    const isPlusOrEquals =
      event.key === '=' || event.key === '+' || event.code === 'Equal';
    if (isPlusOrEquals) {
      return event.shiftKey ? { type: 'fitView' } : { type: 'zoomIn' };
    }
    if (event.key === '-' || event.key === '_' || event.code === 'Minus') {
      return { type: 'zoomOut' };
    }
    if ((event.key === '0' || event.code === 'Digit0') && !event.shiftKey) {
      return { type: 'zoomReset' };
    }
    return null;
  }

  if (event.metaKey || event.ctrlKey || event.altKey) {
    return null;
  }

  if (event.key === 'Escape') {
    return { type: 'escape' };
  }

  if (context.isSingleMindSelected) {
    return null;
  }

  if (event.key === '?' && !event.repeat) {
    return { type: 'openShortcuts' };
  }

  if (!event.shiftKey) {
    const pointer = SINGLE_KEY_TO_TOOL_POINTER[lowerKey];
    if (pointer !== undefined) {
      return { type: 'selectTool', pointer };
    }
    if (lowerKey === 'i' && !event.repeat) {
      return { type: 'insertImage' };
    }
  }

  return null;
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
  const fit = isMac ? '⌘ ⇧ +' : 'Ctrl + Shift + +';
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
      description: 'Return active drawing tool to Select pointer or clear selection',
    },
    {
      category: 'Mindmap & Canvas',
      keys: 'V / H',
      description: 'Switch to Select (V) or Pan (H) tool when not editing a mindmap node',
    },
    {
      category: 'Mindmap & Canvas',
      keys: 'R / O / D / A / T / P',
      description: 'Rectangle, Ellipse, Diamond, Arrow, Text, or Pen tool',
    },
    {
      category: 'Mindmap & Canvas',
      keys: 'I',
      description: 'Insert local image (PNG/JPEG/WebP)',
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
      description: 'Zoom in, zoom out, or reset zoom to 100%',
    },
    {
      category: 'View & Zoom',
      keys: fit,
      description: 'Fit entire mindmap/whiteboard inside viewport',
    },
    {
      category: 'View & Zoom',
      keys: '?',
      description: 'Open this Keyboard Shortcuts reference',
    },
  ];
}
