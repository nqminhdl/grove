import {
  BoardCreationMode,
  getFirstTextManage,
  setCreationMode,
  WithTextPluginKey,
  type CommonImageItem,
  type WithTextPluginOptions,
} from '@plait/common';
import {
  BoardTransforms,
  getHitElementByPoint,
  getSelectedElements,
  PlaitBoard,
  PlaitPointerType,
  toHostPoint,
  toViewBoxPoint,
  Transforms,
  type PlaitElement,
  type PlaitOperation,
  type PlaitOptionsBoard,
  type PlaitPlugin,
  type Point,
} from '@plait/core';
import { DrawTransforms, PlaitDrawElement } from '@plait/draw';
import { getSelectedMindElements, MindElement as PlaitMindElementHelper, MindTransforms, PlaitMind } from '@plait/mind';
import { LinkEditor } from '@plait/text-plugins';
import { Editor as SlateEditor, Transforms as SlateTransforms, type Editor } from 'slate';
import type { ReactEditor } from 'slate-react';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_UNDO_STEPS,
  ORGANIC_BRANCH_PALETTE,
} from '../../shared/limits.ts';
import {
  sanitizeBoardDocumentLinks,
  sanitizePlainTextOrHtml,
  validateSafeHttpUrl,
  validateSafeImageUrl,
  type SanitizableCanvasElement,
  type SanitizableMindNode,
} from '../../shared/sanitize.ts';
import {
  detectShortcutPlatform,
  resolveWorkspaceShortcutAction,
} from '../state/platformShortcuts.ts';
import { FREEHAND_POINTER, isFreehandElement } from './freehandPlugin.ts';

export type WarningNotifier = (message: string) => void;

export interface LocalWorkspacePluginOptions {
  onWarning?: WarningNotifier;
  onUploadAsset?: (file: File) => Promise<CommonImageItem | null>;
  onPointerSynced?: (pointer: string) => void;
  onTriggerInsertImage?: () => void;
  onOpenShortcuts?: () => void;
}

function extractDrawTextContent(element: PlaitElement): string {
  const textRoot = (
    element as {
      text?: {
        children?: Array<{ text?: string; children?: Array<{ text?: string }> }>;
      };
    }
  ).text;
  if (!textRoot || !Array.isArray(textRoot.children)) {
    return '';
  }
  return textRoot.children
    .map((child) =>
      Array.isArray(child.children)
        ? child.children.map((leaf) => leaf.text ?? '').join('')
        : (child.text ?? ''),
    )
    .join('')
    .trim();
}

const PLACEHOLDER_TEXT_VALUES = new Set(['Text', '\u6587\u672c']);

function isEditableDomTarget(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.closest('[contenteditable="true"], [contenteditable=""]') !== null;
}

const ALLOWED_CANVAS_ELEMENT_TYPES = new Set([
  'mindmap',
  'mind',
  'mind_child',
  'geometry',
  'arrow-line',
  'vector-line',
  'image',
  'table',
  'swimlane',
  'freehand',
  'group',
]);

function withSanitizedSlatePaste(onWarning?: WarningNotifier) {
  return (baseEditor: Editor): Editor => {
    const editor = baseEditor as Editor & Partial<ReactEditor>;
    const insertData = editor.insertData?.bind(editor);
    const insertText = editor.insertText.bind(editor);

    editor.insertText = (text: string) => {
      const safeUrl = validateSafeHttpUrl(text.trim());
      if (safeUrl !== null && text.trim() === safeUrl) {
        LinkEditor.wrapLink(editor, text.trim(), safeUrl);
        return;
      }
      const cleaned = sanitizePlainTextOrHtml(text);
      if (cleaned.strippedHtmlCount > 0) {
        onWarning?.(cleaned.warnings.join(' '));
      }
      insertText(cleaned.text);
    };

    editor.insertData = (data: DataTransfer) => {
      const html = data.getData('text/html');
      const plain = data.getData('text/plain');

      if (html && html.trim().length > 0) {
        const cleaned = sanitizePlainTextOrHtml(html);
        if (cleaned.strippedHtmlCount > 0) {
          onWarning?.(cleaned.warnings.join(' '));
        }
        const safeUrl = validateSafeHttpUrl(cleaned.text.trim());
        if (safeUrl !== null) {
          LinkEditor.wrapLink(editor, cleaned.text.trim(), safeUrl);
          return;
        }
        const fallbackText = cleaned.text.trim().length > 0 ? cleaned.text : plain;
        const safePlain = sanitizePlainTextOrHtml(fallbackText);
        editor.insertText(safePlain.text.replace(/\t+/g, ' ').trim());
        return;
      }

      if (plain) {
        const trimmed = plain.trim();
        const safeUrl = validateSafeHttpUrl(trimmed);
        if (safeUrl !== null && trimmed === safeUrl) {
          LinkEditor.wrapLink(editor, trimmed, safeUrl);
          return;
        }
        const cleaned = sanitizePlainTextOrHtml(plain);
        if (cleaned.strippedHtmlCount > 0) {
          onWarning?.(cleaned.warnings.join(' '));
        }
        insertText(cleaned.text.replace(/\r?\n$/, '').replace(/\t+/g, ' '));
        return;
      }

      insertData?.(data);
    };

    return editor;
  };
}

function sanitizeClipboardMindNode(
  rawNode: Record<string, unknown>,
  warnings: string[],
): SanitizableMindNode | null {
  const type = rawNode.type;
  if (type !== 'mindmap' && type !== 'mind' && type !== 'mind_child') {
    return null;
  }
  const id =
    typeof rawNode.id === 'string' && rawNode.id.length > 0 ? rawNode.id : crypto.randomUUID();
  const rawData = (rawNode.data ?? {}) as Record<string, unknown>;
  const rawTopic = (rawData.topic ?? {
    type: 'paragraph',
    children: [{ text: '' }],
  }) as SanitizableMindNode['data']['topic'];
  const childrenInput = Array.isArray(rawNode.children) ? rawNode.children : [];

  const maybeImg = rawData.image as { url?: string; width?: number; height?: number } | undefined;
  let safeImage: SanitizableMindNode['data']['image'] | undefined;
  if (maybeImg !== undefined && typeof maybeImg.url === 'string') {
    const validImg = validateSafeImageUrl(maybeImg.url);
    if (validImg !== null && typeof maybeImg.width === 'number' && typeof maybeImg.height === 'number') {
      safeImage = { url: validImg, width: maybeImg.width, height: maybeImg.height };
    } else {
      warnings.push('Stripped remote or unsafe node image URL during paste.');
    }
  }

  const cleanNode: SanitizableMindNode = {
    id,
    type: 'mind_child',
    data: {
      topic: rawTopic,
      ...(typeof rawData.link === 'string' ? { link: rawData.link } : {}),
      ...(Array.isArray(rawData.emojis)
        ? { emojis: rawData.emojis as Array<{ name: string }> }
        : {}),
      ...(safeImage !== undefined ? { image: safeImage } : {}),
    },
    children: childrenInput
      .map((child) => sanitizeClipboardMindNode(child as Record<string, unknown>, warnings))
      .filter((c): c is SanitizableMindNode => c !== null),
  };

  return cleanNode;
}

const THEME_PRESET_FILLS = new Set([
  '#dbeafe',
  '#dcfce7',
  '#fef3c7',
  '#f3e8ff',
  '#ffe4e6',
  '#1e3a5f',
  '#14532d',
  '#451a03',
  '#3b0764',
  '#4c0519',
]);

/**
 * Custom v2 workspace guard plugin providing local `board.renderImage`, native Unicode emoji
 * rendering, SQLite asset upload on image paste, HTML/URL sanitization, and `MAX_UNDO_STEPS` capping.
 */
export function createLocalMindmapGuardPlugin(
  configOrWarning?: WarningNotifier | LocalWorkspacePluginOptions,
): PlaitPlugin {
  const opts: LocalWorkspacePluginOptions =
    typeof configOrWarning === 'function' ? { onWarning: configOrWarning } : (configOrWarning ?? {});
  const { onWarning, onUploadAsset, onPointerSynced, onTriggerInsertImage, onOpenShortcuts } = opts;

  return (baseBoard: PlaitBoard): PlaitBoard => {
    const board = baseBoard as PlaitBoard & {
      getI18nValue?: (key: string) => string | null;
      renderEmoji?: (
        container: Element | DocumentFragment,
        props: { emojiItem: { name: string }; fontSize: number },
      ) => {
        destroy: () => void;
        update: (nextProps: { emojiItem: { name: string }; fontSize: number }) => void;
      };
      renderImage?: (
        container: Element | DocumentFragment,
        props: {
          board: PlaitBoard;
          imageItem: CommonImageItem;
          element: unknown;
          isFocus?: boolean;
          getRectangle: () => { width: number; height: number };
        },
      ) => {
        destroy: () => void;
        update: (nextProps: { imageItem?: CommonImageItem; isFocus?: boolean }) => void;
      };
    };

    const {
      apply,
      applyTheme,
      dblClick,
      insertFragment,
      keyDown,
      globalKeyDown,
      globalPointerUp,
    } = board;
    const handledShortcutEvents = new WeakSet<KeyboardEvent>();

    board.getI18nValue = (key: string) => {
      switch (key) {
        case 'geometry-text':
        case 'line-text':
          return 'Text';
        case 'mindCentralText':
          return 'Central Topic';
        case 'abstractNodeText':
          return 'Summary';
        default:
          return null;
      }
    };

    board.dblClick = (event: MouseEvent) => {
      if (!PlaitBoard.isReadonly(board)) {
        const point = toViewBoxPoint(board, toHostPoint(board, event.x, event.y));
        const hitElement = getHitElementByPoint(board, point, undefined, false);
        const shouldClearPlaceholder =
          hitElement !== undefined &&
          PlaitDrawElement.isText(hitElement) &&
          PLACEHOLDER_TEXT_VALUES.has(extractDrawTextContent(hitElement));

        dblClick(event);

        if (shouldClearPlaceholder && hitElement !== undefined) {
          const textManage = getFirstTextManage(hitElement);
          const editor = textManage?.editor;
          if (editor !== undefined && editor.children.length > 0) {
            const start = SlateEditor.start(editor, [0]);
            const end = SlateEditor.end(editor, [0]);
            SlateTransforms.delete(editor, { at: { anchor: start, focus: end } });
            SlateTransforms.select(editor, SlateEditor.start(editor, [0]));
          }
        }
        return;
      }
      dblClick(event);
    };

    board.applyTheme = (element) => {
      if (PlaitMind.isMind(element)) {
        const fill = (element as { fill?: string }).fill?.toLowerCase();
        // Keep theme-independent template fills and borders intact across Light/Dark toggles.
        if (fill === undefined || !THEME_PRESET_FILLS.has(fill)) {
          return;
        }
      }
      applyTheme(element);
    };

    const optsBoard = board as unknown as PlaitOptionsBoard;
    if (typeof optsBoard.setPluginOptions === 'function') {
      optsBoard.setPluginOptions<WithTextPluginOptions>(WithTextPluginKey, {
        textPlugins: [withSanitizedSlatePaste(onWarning)],
      });
    }

    board.renderEmoji = (container, props) => {
      const span = document.createElement('span');
      span.className = 'mindmap-node-emoji';
      span.textContent = props.emojiItem.name;
      span.style.fontSize = `${props.fontSize}px`;
      container.appendChild(span);

      return {
        update: (nextProps) => {
          span.textContent = nextProps.emojiItem.name;
          span.style.fontSize = `${nextProps.fontSize}px`;
        },
        destroy: () => {
          span.remove();
        },
      };
    };

    board.renderImage = (container, props) => {
      const wrapper = document.createElement('div');
      wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
      wrapper.className = 'workspace-image-container';

      const img = document.createElement('img');
      img.className = 'workspace-rendered-image';
      img.draggable = false;
      img.alt = '';

      const applySafeImage = (imageItem: CommonImageItem): void => {
        const safeUrl = validateSafeImageUrl(imageItem.url, { allowRasterDataUri: true });
        if (safeUrl !== null) {
          img.src = safeUrl;
          img.style.display = 'block';
        } else {
          img.removeAttribute('src');
          img.style.display = 'none';
        }
      };

      applySafeImage(props.imageItem);
      wrapper.appendChild(img);
      container.appendChild(wrapper);

      return {
        update: (nextProps) => {
          if (nextProps.imageItem !== undefined) {
            applySafeImage(nextProps.imageItem);
          }
          if (nextProps.isFocus !== undefined) {
            img.dataset.focused = String(nextProps.isFocus);
          }
        },
        destroy: () => {
          wrapper.remove();
        },
      };
    };

    board.globalKeyDown = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        isEditableDomTarget(event.target) ||
        (typeof document !== 'undefined' && document.querySelector('[role="dialog"]') !== null)
      ) {
        return;
      }
      if (!PlaitBoard.isReadonly(board)) {
        const selected = getSelectedElements(board);
        const firstSelected = selected[0];
        const isSingleTextCapableSelected =
          selected.length === 1 &&
          firstSelected !== undefined &&
          (PlaitMindElementHelper.isMindElement(board, firstSelected) ||
            PlaitMind.isMind(firstSelected) ||
            PlaitDrawElement.isGeometry(firstSelected));
        const hasOpenDialog =
          typeof document !== 'undefined' && document.querySelector('[role="dialog"]') !== null;
        const action = resolveWorkspaceShortcutAction(event, detectShortcutPlatform(), {
          isTextEditing: PlaitBoard.hasBeenTextEditing(board) || isEditableDomTarget(event.target),
          hasOpenDialog,
          isSingleMindSelected: isSingleTextCapableSelected,
        });

        if (action !== null) {
          if (action.type === 'escape') {
            globalKeyDown(event);
            if (PlaitBoard.getPointer(board) !== PlaitPointerType.selection) {
              setCreationMode(board, undefined as unknown as BoardCreationMode);
              BoardTransforms.updatePointerType(board, PlaitPointerType.selection);
              onPointerSynced?.(PlaitPointerType.selection);
              handledShortcutEvents.add(event);
              event.preventDefault();
            } else if (selected.length > 0) {
              Transforms.setSelection(board, null);
              handledShortcutEvents.add(event);
              event.preventDefault();
            }
            return;
          }

          if (action.type === 'selectTool') {
            if (action.pointer === 'selection') {
              globalKeyDown(event);
            }
            const isDrawingTool = action.pointer !== 'selection' && action.pointer !== 'hand';
            if (isDrawingTool) {
              setCreationMode(board, BoardCreationMode.drawing);
            } else {
              setCreationMode(board, undefined as unknown as BoardCreationMode);
            }
            BoardTransforms.updatePointerType(board, action.pointer);
            onPointerSynced?.(action.pointer);
            handledShortcutEvents.add(event);
            event.preventDefault();
            return;
          }

          if (action.type === 'insertImage') {
            handledShortcutEvents.add(event);
            event.preventDefault();
            onTriggerInsertImage?.();
            return;
          }

          if (action.type === 'openShortcuts') {
            handledShortcutEvents.add(event);
            event.preventDefault();
            onOpenShortcuts?.();
            return;
          }

          if (action.type === 'undo') {
            handledShortcutEvents.add(event);
            event.preventDefault();
            board.undo();
            return;
          }

          if (action.type === 'redo') {
            handledShortcutEvents.add(event);
            event.preventDefault();
            board.redo();
            return;
          }

          if (action.type === 'zoomIn') {
            handledShortcutEvents.add(event);
            event.preventDefault();
            BoardTransforms.updateZoom(board, Math.min(4, board.viewport.zoom + 0.15));
            return;
          }

          if (action.type === 'zoomOut') {
            handledShortcutEvents.add(event);
            event.preventDefault();
            BoardTransforms.updateZoom(board, Math.max(0.2, board.viewport.zoom - 0.15));
            return;
          }

          if (action.type === 'zoomReset') {
            handledShortcutEvents.add(event);
            event.preventDefault();
            BoardTransforms.updateZoom(board, 1);
            return;
          }

          if (action.type === 'fitView') {
            handledShortcutEvents.add(event);
            event.preventDefault();
            BoardTransforms.fitViewport(board);
            return;
          }
        }
      }

      globalKeyDown(event);
    };

    board.keyDown = (event: KeyboardEvent) => {
      if (handledShortcutEvents.has(event)) {
        return;
      }
      if (
        (event.key === 'm' || event.key === 'M') &&
        !event.metaKey &&
        !event.ctrlKey &&
        getSelectedElements(board).length === 0
      ) {
        return;
      }
      keyDown(event);
    };

    board.globalPointerUp = (event: PointerEvent) => {
      globalPointerUp(event);
      onPointerSynced?.(PlaitBoard.getPointer(board));
    };

    board.apply = (operation: PlaitOperation) => {
      if (
        operation.type === 'insert_node' &&
        operation.path.length === 1 &&
        board.children.length >= 1
      ) {
        const rawNode = operation.node as unknown as Record<string, unknown>;
        const nodeType = String(rawNode.type ?? '');
        if (
          (nodeType === 'mindmap' || nodeType === 'mind') &&
          board.children.some((el) => PlaitMind.isMind(el))
        ) {
          // Keep mindmap root addition explicit via import or single-tree invariant; allow multiple draw/freehand shapes alongside it!
          onWarning?.('Board already contains a mindmap tree; new nodes insert as child topics or canvas diagrams.');
          return;
        }
      }

      if (operation.type === 'insert_node') {
        const rawNode = operation.node as unknown as Record<string, unknown>;
        const nodeType = String(rawNode.type ?? '');
        if (!ALLOWED_CANVAS_ELEMENT_TYPES.has(nodeType)) {
          return;
        }

        if (nodeType === 'image' && typeof rawNode.url === 'string') {
          if (validateSafeImageUrl(rawNode.url) === null) {
            onWarning?.('Blocked remote or SVG image element.');
            return;
          }
        }
        const rawData = rawNode.data as Record<string, unknown> | undefined;
        if (rawData?.image !== undefined) {
          const rawImg = rawData.image as { url?: string };
          if (typeof rawImg.url !== 'string' || validateSafeImageUrl(rawImg.url) === null) {
            delete rawData.image;
            onWarning?.('Blocked remote or unsafe node image URL.');
          }
        }

        // Preserve underline + curved branch styling when adding children under any parent whose
        // existing children use underline shape (covers both Root in Organic and Pills in Business Hybrid).
        if (nodeType === 'mind_child' && operation.path.length >= 2 && rawNode.shape === undefined) {
          let cursor: { children?: Array<Record<string, unknown>>; isRoot?: boolean; branchShape?: unknown; branchColor?: unknown; fill?: unknown } | undefined =
            board.children[operation.path[0]!] as unknown as typeof cursor;
          for (let idx = 1; idx < operation.path.length - 1 && cursor !== undefined; idx += 1) {
            cursor = cursor.children?.[operation.path[idx]!] as typeof cursor;
          }
          const underlineSibling = cursor?.children?.find((c) => c.shape === 'underline');
          if (underlineSibling !== undefined) {
            delete rawNode.fill;
            delete rawNode.strokeColor;
            rawNode.shape = 'underline';
            if (rawNode.branchShape === undefined) {
              rawNode.branchShape =
                underlineSibling.branchShape ?? cursor?.branchShape ?? 'bight';
            }
            if (rawNode.branchColor === undefined && cursor?.children) {
              rawNode.branchColor = cursor.isRoot
                ? ORGANIC_BRANCH_PALETTE[cursor.children.length % ORGANIC_BRANCH_PALETTE.length]
                : (cursor.branchColor ?? cursor.fill ?? underlineSibling.branchColor);
            }
          }
        }
      }

      apply(operation);

      const history = board.history as { undos?: unknown[] } | undefined;
      if (history?.undos && history.undos.length > MAX_UNDO_STEPS) {
        history.undos.splice(0, history.undos.length - MAX_UNDO_STEPS);
      }
    };

    board.insertFragment = (clipboardData, targetPoint, operationType) => {
      if (clipboardData === null) {
        return;
      }

      if (clipboardData.files && clipboardData.files.length > 0) {
        const file = clipboardData.files[0]!;
        if (!ALLOWED_IMAGE_MIME_TYPES.some((allowed) => allowed === file.type)) {
          onWarning?.('Blocked unsupported clipboard image type (only PNG, JPEG, and WebP are allowed; SVG uploads are blocked).');
          return;
        }
        if (onUploadAsset !== undefined) {
          const selectedBefore = getSelectedElements(board);
          const selectedMind = getSelectedMindElements(board)[0] ?? null;
          void onUploadAsset(file)
            .then((imageItem) => {
              if (imageItem === null) return;
              if (selectedMind !== null && selectedBefore.length === 1) {
                MindTransforms.setImage(board, selectedMind, imageItem);
              } else {
                DrawTransforms.insertImage(board, imageItem, targetPoint as Point | undefined);
              }
            })
            .catch((err) => {
              onWarning?.(err instanceof Error ? err.message : 'Failed to store pasted image locally.');
            });
          return;
        }
      }

      const nextData = { ...clipboardData };
      const warnings: string[] = [];

      if (typeof nextData.text === 'string' && nextData.text.length > 0) {
        const cleaned = sanitizePlainTextOrHtml(nextData.text);
        nextData.text = cleaned.text;
        warnings.push(...cleaned.warnings);
      }

      if (Array.isArray(nextData.elements)) {
        const sanitizedElements: Array<SanitizableMindNode | SanitizableCanvasElement> = [];
        for (const el of nextData.elements) {
          if (PlaitMindElementHelper.isMindElement(board, el) || PlaitMind.isMind(el)) {
            const clean = sanitizeClipboardMindNode(
              el as unknown as Record<string, unknown>,
              warnings,
            );
            if (clean !== null) {
              sanitizedElements.push(clean);
            }
          } else if (PlaitDrawElement.isDrawElement(el) || isFreehandElement(el)) {
            const candidate = el as unknown as SanitizableCanvasElement;
            if (candidate.type === 'image' && typeof candidate.url === 'string') {
              if (validateSafeImageUrl(candidate.url) === null) {
                warnings.push('Stripped unsafe image URL during paste.');
                continue;
              }
            }
            sanitizedElements.push(candidate);
          }
        }
        const wrapped = sanitizeBoardDocumentLinks({
          schemaVersion: 2,
          elements: sanitizedElements,
        });
        warnings.push(...wrapped.warnings);
        nextData.elements = wrapped.document.elements as unknown as typeof nextData.elements;
      }

      if (warnings.length > 0) {
        onWarning?.(Array.from(new Set(warnings)).join(' '));
      }

      if ((PlaitBoard.getPointer(board) as string) === FREEHAND_POINTER) {
        setCreationMode(board, undefined as unknown as BoardCreationMode);
        BoardTransforms.updatePointerType(board, PlaitPointerType.selection);
      }

      insertFragment(nextData, targetPoint, operationType);
    };

    return board;
  };
}
