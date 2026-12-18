import { WithTextPluginKey, type WithTextPluginOptions } from '@plait/common';
import {
  PlaitPointerType,
  type PlaitBoard,
  type PlaitOperation,
  type PlaitOptionsBoard,
  type PlaitPlugin,
} from '@plait/core';
import { MindElement as PlaitMindElementHelper, PlaitMind } from '@plait/mind';
import { LinkEditor } from '@plait/text-plugins';
import type { Editor } from 'slate';
import type { ReactEditor } from 'slate-react';
import { MAX_UNDO_STEPS } from '../../shared/limits.ts';
import {
  sanitizeBoardDocumentLinks,
  sanitizePlainTextOrHtml,
  validateSafeHttpUrl,
  type SanitizableMindNode,
} from '../../shared/sanitize.ts';

export type WarningNotifier = (message: string) => void;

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

  if (rawData.image !== undefined) {
    warnings.push('Stripped binary/remote node image during paste (unsupported in v1).');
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
    },
    children: childrenInput
      .map((child) => sanitizeClipboardMindNode(child as Record<string, unknown>, warnings))
      .filter((c): c is SanitizableMindNode => c !== null),
  };

  return cleanNode;
}

/**
 * Custom v1 plugin enforcing single-root mindmap tree invariants, native Unicode emoji rendering,
 * HTML/URL sanitization at canvas & text paste boundaries, and `MAX_UNDO_STEPS` capping.
 */
export function createLocalMindmapGuardPlugin(onWarning?: WarningNotifier): PlaitPlugin {
  return (baseBoard: PlaitBoard): PlaitBoard => {
    const board = baseBoard as PlaitBoard & {
      renderEmoji?: (
        container: Element | DocumentFragment,
        props: {
          emojiItem: { name: string };
          fontSize: number;
        },
      ) => {
        destroy: () => void;
        update: (nextProps: { emojiItem: { name: string }; fontSize: number }) => void;
      };
    };

    const { apply, insertFragment, keyDown } = board;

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

    board.keyDown = (event: KeyboardEvent) => {
      if ((event.key === 'm' || event.key === 'M') && !event.metaKey && !event.ctrlKey) {
        return;
      }
      keyDown(event);
      if (board.pointer !== PlaitPointerType.selection && board.pointer !== PlaitPointerType.hand) {
        board.pointer = PlaitPointerType.selection;
      }
    };

    board.apply = (operation: PlaitOperation) => {
      if (
        operation.type === 'insert_node' &&
        operation.path.length === 1 &&
        board.children.length >= 1
      ) {
        onWarning?.('Single-root workspace supports one mindmap tree per board in v1.');
        return;
      }
      if (
        operation.type === 'remove_node' &&
        operation.path.length === 1 &&
        board.children.length <= 1
      ) {
        return;
      }
      if (operation.type === 'insert_node') {
        const rawNode = operation.node as unknown as Record<string, unknown>;
        const nodeType = rawNode.type;
        if (nodeType !== 'mindmap' && nodeType !== 'mind' && nodeType !== 'mind_child') {
          return;
        }
        const rawData = rawNode.data as Record<string, unknown> | undefined;
        if (rawData && rawData.image !== undefined) {
          delete rawData.image;
          onWarning?.('Stripped node image (unsupported in v1).');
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

      const nextData = { ...clipboardData };
      const warnings: string[] = [];

      if (typeof nextData.text === 'string' && nextData.text.length > 0) {
        const cleaned = sanitizePlainTextOrHtml(nextData.text);
        nextData.text = cleaned.text;
        warnings.push(...cleaned.warnings);
      }

      if (Array.isArray(nextData.elements)) {
        const sanitizedRoots: SanitizableMindNode[] = [];
        for (const el of nextData.elements) {
          if (PlaitMindElementHelper.isMindElement(board, el) || PlaitMind.isMind(el)) {
            const clean = sanitizeClipboardMindNode(
              el as unknown as Record<string, unknown>,
              warnings,
            );
            if (clean !== null) {
              sanitizedRoots.push(clean);
            }
          }
        }
        const wrapped = sanitizeBoardDocumentLinks({
          schemaVersion: 1,
          elements: sanitizedRoots,
        });
        warnings.push(...wrapped.warnings);
        nextData.elements = wrapped.document.elements as unknown as typeof nextData.elements;
      }

      if (warnings.length > 0) {
        onWarning?.(Array.from(new Set(warnings)).join(' '));
      }

      insertFragment(nextData, targetPoint, operationType);
    };

    return board;
  };
}
