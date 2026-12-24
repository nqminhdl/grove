import { MessageSquare, RefreshCw, Send, Settings, Sparkles, Square, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHAT_IDLE_NUDGE_MS,
  MAX_MARKDOWN_INPUT_BYTES,
  MAX_MERMAID_INPUT_BYTES,
} from '../../shared/limits.ts';
import {
  extractFencedBlock,
  type ChatHealthResponse,
  type ChatMessage,
  type ChatShipFormat,
} from '../../shared/chat.ts';
import { BoardDocumentSchema, type BoardDocument } from '../../shared/schema.ts';
import { apiClient, ApiClientError } from '../api/client.ts';
import { convertMarkdownToMindmap } from '../editor/markdownImport.ts';
import { convertMermaidToPlaitElements } from '../editor/mermaidImport.ts';

interface ChatPanelProps {
  open: boolean;
  activeBoardId: string | null;
  onClose: () => void;
  getBoardOutline: () => string;
  onReplaceBoardDocument: (doc: BoardDocument) => Promise<boolean>;
}

function byteLengthUtf8(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function ChatPanel({
  open,
  activeBoardId,
  onClose,
  getBoardOutline,
  onReplaceBoardDocument,
}: ChatPanelProps) {
  const [health, setHealth] = useState<ChatHealthResponse | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [selectedModel, setSelectedModel] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [includeBoardOutline, setIncludeBoardOutline] = useState(true);
  const [shipFormat, setShipFormat] = useState<ChatShipFormat>('markdown');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [shipping, setShipping] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [shipError, setShipError] = useState<string | null>(null);
  const [idlePulse, setIdlePulse] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsUrl, setSettingsUrl] = useState('');
  const [settingsUsername, setSettingsUsername] = useState('');
  const [settingsPassword, setSettingsPassword] = useState('');
  const [settingsHasPassword, setSettingsHasPassword] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const streamAbortRef = useRef<AbortController | null>(null);
  const shipAbortRef = useRef<AbortController | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const clearIdleTimer = useCallback((): void => {
    if (idleTimerRef.current !== null) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    setIdlePulse(false);
  }, []);

  const scheduleIdleNudge = useCallback((): void => {
    clearIdleTimer();
    idleTimerRef.current = setTimeout(() => {
      setIdlePulse(true);
      idleTimerRef.current = null;
    }, CHAT_IDLE_NUDGE_MS);
  }, [clearIdleTimer]);

  const checkHealth = useCallback(async (): Promise<void> => {
    setCheckingHealth(true);
    try {
      const next = await apiClient.fetchChatHealth();
      setHealth(next);
      setSelectedModel((prev) => {
        if (next.models.length === 0) return '';
        if (prev.length > 0 && next.models.includes(prev)) return prev;
        return next.models[0] ?? '';
      });
    } catch {
      setHealth({
        reachable: false,
        baseUrl: 'http://127.0.0.1:1234/v1',
        models: [],
        error: 'Could not check LM Studio status.',
      });
    } finally {
      setCheckingHealth(false);
    }
  }, []);

  const loadSettings = useCallback(async (): Promise<void> => {
    try {
      const cfg = await apiClient.fetchChatSettings();
      setSettingsUrl(cfg.baseUrl);
      setSettingsUsername(cfg.username);
      setSettingsHasPassword(cfg.hasPassword);
      setSettingsPassword('');
      setSettingsError(null);
    } catch {
      setSettingsError('Could not load connection settings.');
    }
  }, []);

  const handleSaveSettings = async (clearPassword = false): Promise<void> => {
    setSavingSettings(true);
    setSettingsError(null);
    try {
      const saved = await apiClient.updateChatSettings({
        baseUrl: settingsUrl.trim(),
        username: settingsUsername.trim(),
        ...(clearPassword
          ? { clearPassword: true }
          : settingsPassword.length > 0
            ? { password: settingsPassword }
            : {}),
      });
      setSettingsUrl(saved.baseUrl);
      setSettingsUsername(saved.username);
      setSettingsHasPassword(saved.hasPassword);
      setSettingsPassword('');
      await checkHealth();
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Failed to save endpoint settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  // Probe health and load saved endpoint settings when panel opens.
  useEffect(() => {
    if (open) {
      void checkHealth();
      void loadSettings();
    }
  }, [open, checkHealth, loadSettings]);

  // Load persisted messages and abort any active stream when switching boards or closing panel.
  useEffect(() => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    shipAbortRef.current?.abort();
    shipAbortRef.current = null;
    setStreaming(false);
    setStreamingText('');
    setShipping(false);
    setErrorMessage(null);
    setShipError(null);
    clearIdleTimer();

    if (!open || activeBoardId === null) {
      return;
    }

    let cancelled = false;
    void apiClient
      .fetchBoardChat(activeBoardId)
      .then((res) => {
        if (!cancelled) {
          setMessages(res.messages);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to load chat history.');
        }
      });

    return () => {
      cancelled = true;
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      shipAbortRef.current?.abort();
      shipAbortRef.current = null;
      clearIdleTimer();
    };
  }, [open, activeBoardId, clearIdleTimer]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText]);

  const hasAssistantReply = messages.some((m) => m.role === 'assistant');

  const handleStopStream = (): void => {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setStreaming(false);
    setStreamingText('');
  };

  const handleSend = async (): Promise<void> => {
    if (
      activeBoardId === null ||
      streaming ||
      shipping ||
      health?.reachable !== true
    ) {
      return;
    }
    const trimmed = input.trim();
    if (trimmed.length === 0) {
      return;
    }

    clearIdleTimer();
    setErrorMessage(null);
    setShipError(null);
    setInput('');
    setStreaming(true);
    setStreamingText('');

    const optimisticUser: ChatMessage = {
      id: `local-${Date.now()}`,
      boardId: activeBoardId,
      role: 'user',
      content: trimmed,
      createdAt: Date.now(),
      seq: (messages[messages.length - 1]?.seq ?? 0) + 1,
    };
    setMessages((prev) => [...prev, optimisticUser]);

    const controller = new AbortController();
    streamAbortRef.current = controller;

    try {
      const boardOutline = includeBoardOutline ? getBoardOutline() : undefined;
      let streamedError: string | null = null;
      await apiClient.streamBoardChat(
        activeBoardId,
        {
          message: trimmed,
          model: selectedModel.length > 0 ? selectedModel : undefined,
          includeBoardOutline,
          boardOutline,
        },
        {
          onDelta: (delta) => {
            setStreamingText((prev) => prev + delta);
          },
          onDone: (done) => {
            setMessages((prev) => [
              ...prev,
              {
                id: done.messageId,
                boardId: activeBoardId,
                role: 'assistant',
                content: done.content,
                createdAt: Date.now(),
                seq: done.seq,
              },
            ]);
            setStreamingText('');
            scheduleIdleNudge();
          },
          onError: (errData) => {
            streamedError = errData.error;
            setErrorMessage(errData.error);
            setStreamingText('');
          },
        },
        controller.signal,
      );
      if (streamedError === null && !controller.signal.aborted) {
        const refreshed = await apiClient.fetchBoardChat(activeBoardId);
        setMessages(refreshed.messages);
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setErrorMessage(
          err instanceof ApiClientError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Failed to send message.',
        );
      }
      setStreamingText('');
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setStreaming(false);
    }
  };

  const handleClearChat = async (): Promise<void> => {
    if (activeBoardId === null) {
      return;
    }
    if (!window.confirm('Clear all chat messages for this board?')) {
      return;
    }
    handleStopStream();
    clearIdleTimer();
    setShipError(null);
    setErrorMessage(null);
    try {
      await apiClient.clearBoardChat(activeBoardId);
      setMessages([]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to clear chat.');
    }
  };

  const handleShip = async (retryHint?: string): Promise<void> => {
    if (activeBoardId === null || streaming || shipping || !hasAssistantReply) {
      return;
    }
    clearIdleTimer();
    setShipError(null);
    setErrorMessage(null);
    setShipping(true);

    const controller = new AbortController();
    shipAbortRef.current = controller;

    try {
      const boardOutline = includeBoardOutline ? getBoardOutline() : undefined;
      const result = await apiClient.shipBoardChat(
        activeBoardId,
        {
          format: shipFormat,
          model: selectedModel.length > 0 ? selectedModel : undefined,
          includeBoardOutline,
          boardOutline,
          retryHint,
        },
        controller.signal,
      );

      const extracted = extractFencedBlock(result.rawOutput || result.extractedContent, shipFormat);
      if (extracted.trim().length === 0) {
        setShipError('Model returned empty output. Retry formatting or continue chatting.');
        return;
      }

      let candidateDoc: BoardDocument;
      if (shipFormat === 'markdown') {
        if (byteLengthUtf8(extracted) > MAX_MARKDOWN_INPUT_BYTES) {
          setShipError(`Markdown output exceeds limit (${MAX_MARKDOWN_INPUT_BYTES} bytes).`);
          return;
        }
        const converted = convertMarkdownToMindmap(extracted);
        if (converted.nodeCount === 0) {
          setShipError('No valid mindmap outline found in Markdown output.');
          return;
        }
        candidateDoc = converted.document;
      } else {
        if (byteLengthUtf8(extracted) > MAX_MERMAID_INPUT_BYTES) {
          setShipError(`Mermaid output exceeds limit (${MAX_MERMAID_INPUT_BYTES} bytes).`);
          return;
        }
        const converted = convertMermaidToPlaitElements(extracted);
        if (converted.elementCount === 0) {
          setShipError('No valid elements found in Mermaid output.');
          return;
        }
        candidateDoc = {
          schemaVersion: 2,
          elements: converted.elements,
        };
      }

      const validated = BoardDocumentSchema.safeParse(candidateDoc);
      if (!validated.success) {
        setShipError(`Generated board failed validation: ${validated.error.issues[0]?.message ?? 'Invalid document.'}`);
        return;
      }

      const replaced = await onReplaceBoardDocument(validated.data);
      if (!replaced) {
        setShipError('Could not update the current board. Resolve any save conflict and retry.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setShipError(
        err instanceof Error ? err.message : 'Failed to convert chat into a mindmap board.',
      );
    } finally {
      if (shipAbortRef.current === controller) {
        shipAbortRef.current = null;
      }
      setShipping(false);
    }
  };

  if (!open) {
    return null;
  }

  const isOnline = health?.reachable === true;

  return (
    <aside className="chat-panel" aria-label="Local AI Chat" data-testid="chat-panel">
      <div className="chat-panel-header">
        <div className="chat-panel-title">
          <MessageSquare size={15} />
          <span>Local LLM Chat</span>
        </div>
        <div className="chat-panel-header-actions">
          <button
            type="button"
            className="icon-btn"
            title="LM Studio connection settings"
            aria-label="LM Studio connection settings"
            data-testid="chat-settings-btn"
            onClick={() => setShowSettings((prev) => !prev)}
          >
            <Settings size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Check LM Studio status"
            aria-label="Check LM Studio status"
            disabled={checkingHealth}
            onClick={() => void checkHealth()}
          >
            <RefreshCw size={14} className={checkingHealth ? 'chat-spin' : undefined} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Close chat panel"
            aria-label="Close chat panel"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="chat-status-bar" data-online={isOnline ? 'true' : 'false'}>
        <span className="chat-status-dot" />
        <span className="chat-status-text">
          {isOnline
            ? 'LM Studio online'
            : (health?.error ?? 'LM Studio offline')}
        </span>
        {isOnline && health.models.length > 0 && (
          <select
            className="chat-model-select"
            aria-label="Local model"
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
          >
            {health.models.map((modelId) => (
              <option key={modelId} value={modelId}>
                {modelId}
              </option>
            ))}
          </select>
        )}
      </div>

      {showSettings && (
        <div className="chat-settings-panel" data-testid="chat-settings-panel">
          <label className="chat-settings-field">
            <span>Endpoint URL</span>
            <input
              type="text"
              className="text-input"
              placeholder="http://127.0.0.1:1234/v1"
              value={settingsUrl}
              onChange={(e) => setSettingsUrl(e.target.value)}
              data-testid="chat-settings-url"
            />
          </label>
          <label className="chat-settings-field">
            <span>Username (optional)</span>
            <input
              type="text"
              className="text-input"
              autoComplete="off"
              value={settingsUsername}
              onChange={(e) => setSettingsUsername(e.target.value)}
              data-testid="chat-settings-username"
            />
          </label>
          <label className="chat-settings-field">
            <span>Password (optional)</span>
            <input
              type="password"
              className="text-input"
              autoComplete="new-password"
              placeholder={settingsHasPassword ? 'Saved (leave blank to keep)' : ''}
              value={settingsPassword}
              onChange={(e) => setSettingsPassword(e.target.value)}
              data-testid="chat-settings-password"
            />
          </label>
          {settingsError !== null && (
            <div className="chat-inline-error" role="alert">
              {settingsError}
            </div>
          )}
          <div className="chat-settings-actions">
            {settingsHasPassword && (
              <button
                type="button"
                className="text-btn"
                disabled={savingSettings}
                onClick={() => void handleSaveSettings(true)}
              >
                Clear password
              </button>
            )}
            <button
              type="button"
              className="text-btn primary"
              disabled={savingSettings || settingsUrl.trim().length === 0}
              onClick={() => void handleSaveSettings(false)}
              data-testid="chat-settings-save"
            >
              {savingSettings ? 'Saving...' : 'Save & Test'}
            </button>
          </div>
        </div>
      )}

      <div className="chat-messages" role="log" aria-live="polite">
        {messages.length === 0 && streamingText.length === 0 && (
          <div className="chat-empty-state">
            Brainstorm ideas here with your local LM Studio model. Chat stays saved to this board.
          </div>
        )}
        {messages.map((msg) => (
          <div key={msg.id} className={`chat-bubble chat-bubble-${msg.role}`}>
            {msg.content}
          </div>
        ))}
        {streaming && streamingText.length > 0 && (
          <div className="chat-bubble chat-bubble-assistant">{streamingText}</div>
        )}
        {streaming && streamingText.length === 0 && (
          <div className="chat-bubble chat-bubble-assistant chat-typing">Thinking...</div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {errorMessage !== null && (
        <div className="chat-inline-error" role="alert">
          {errorMessage}
        </div>
      )}

      {shipError !== null && (
        <div className="chat-inline-error" role="alert" data-testid="chat-ship-error">
          <span>{shipError}</span>
          <button
            type="button"
            className="text-btn"
            disabled={shipping || streaming}
            onClick={() => void handleShip(shipError)}
          >
            Retry formatting
          </button>
        </div>
      )}

      <div className="chat-ship-bar">
        <div className="chat-ship-controls">
          <label
            className="chat-context-toggle"
            title="Send the current board outline so changes update your existing graph instead of starting from scratch."
          >
            <input
              type="checkbox"
              checked={includeBoardOutline}
              onChange={(e) => setIncludeBoardOutline(e.target.checked)}
            />
            <span>Update current board</span>
          </label>
          <select
            className="chat-format-select"
            aria-label="Ship output format"
            value={shipFormat}
            onChange={(e) => setShipFormat(e.target.value as ChatShipFormat)}
          >
            <option value="markdown">Markdown</option>
            <option value="mermaid">Mermaid</option>
          </select>
        </div>
        <div className="chat-ship-hint">
          Ships as Markdown outline by default. Switch to Mermaid for a flowchart or diagram.
        </div>
        <button
          type="button"
          className={`chat-ship-btn${idlePulse ? ' chat-ship-pulse' : ''}`}
          data-testid="confirm-to-ship-btn"
          disabled={!isOnline || streaming || shipping || !hasAssistantReply}
          onMouseEnter={() => clearIdleTimer()}
          onFocus={() => clearIdleTimer()}
          onClick={() => void handleShip()}
        >
          <Sparkles size={14} />
          <span>{shipping ? 'Shipping...' : 'Confirm to Ship'}</span>
        </button>
      </div>

      <div className="chat-composer">
        <textarea
          className="chat-input"
          rows={2}
          placeholder={isOnline ? 'Message local model...' : 'Start LM Studio to chat'}
          disabled={!isOnline || activeBoardId === null || shipping}
          value={input}
          onChange={(e) => {
            clearIdleTimer();
            setInput(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
        <div className="chat-composer-actions">
          <button
            type="button"
            className="icon-btn"
            title="Clear board chat"
            aria-label="Clear board chat"
            disabled={messages.length === 0 && !streaming}
            onClick={() => void handleClearChat()}
          >
            <Trash2 size={14} />
          </button>
          {streaming ? (
            <button
              type="button"
              className="text-btn danger"
              onClick={handleStopStream}
              data-testid="chat-stop-btn"
            >
              <Square size={13} />
              Stop
            </button>
          ) : (
            <button
              type="button"
              className="text-btn primary"
              disabled={!isOnline || activeBoardId === null || shipping || input.trim().length === 0}
              onClick={() => void handleSend()}
              data-testid="chat-send-btn"
            >
              <Send size={13} />
              Send
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
