export type TabSyncEvent =
  | { type: 'board_list_changed'; boardId?: string }
  | { type: 'folder_list_changed' }
  | { type: 'board_saved'; boardId: string; version: number }
  | { type: 'theme_changed'; theme: 'light' | 'dark' | 'system' };

const CHANNEL_NAME = 'local-mindmap-workspace-sync';

export interface TabSyncClient {
  broadcast: (event: TabSyncEvent) => void;
  subscribe: (listener: (event: TabSyncEvent) => void) => () => void;
}

/**
 * Passive BroadcastChannel wrapper notifying sibling same-origin tabs about board mutations
 * without acting as a concurrency lock (SQLite revision checks enforce concurrency).
 */
export function createTabCoordinator(): TabSyncClient {
  if (typeof BroadcastChannel === 'undefined') {
    return {
      broadcast: () => undefined,
      subscribe: () => () => undefined,
    };
  }

  const channel = new BroadcastChannel(CHANNEL_NAME);
  const senderId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`;

  return {
    broadcast: (event) => {
      try {
        channel.postMessage({ senderId, event });
      } catch {
        // Ignore closed channel errors.
      }
    },
    subscribe: (listener) => {
      const handler = (message: MessageEvent<{ senderId?: string; event?: TabSyncEvent }>) => {
        if (message.data?.senderId === senderId || message.data?.event === undefined) {
          return;
        }
        listener(message.data.event);
      };
      channel.addEventListener('message', handler);
      return () => {
        channel.removeEventListener('message', handler);
      };
    },
  };
}
