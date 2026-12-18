import { useCallback, useEffect, useState } from 'react';
import type { ThemePreference } from '../../shared/schema.ts';
import { apiClient } from '../api/client.ts';
import type { TabSyncClient } from './tabCoordination.ts';

export type ResolvedTheme = 'light' | 'dark';

function readSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function resolveThemePreference(
  preference: ThemePreference,
  systemTheme: ResolvedTheme,
): ResolvedTheme {
  return preference === 'system' ? systemTheme : preference;
}

export function useThemePreference(tabSync: TabSyncClient): {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  updateThemePreference: (next: ThemePreference) => Promise<void>;
  refreshThemeFromServer: () => Promise<void>;
} {
  const [preference, setPreference] = useState<ThemePreference>('system');
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(readSystemTheme);

  const resolvedTheme = resolveThemePreference(preference, systemTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return;
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent): void => {
      setSystemTheme(event.matches ? 'dark' : 'light');
    };
    media.addEventListener('change', onChange);
    return () => {
      media.removeEventListener('change', onChange);
    };
  }, []);

  const refreshThemeFromServer = useCallback(async () => {
    try {
      const serverTheme = await apiClient.getThemeSetting();
      setPreference(serverTheme);
    } catch {
      // Keep current preference if offline or starting up.
    }
  }, []);

  useEffect(() => {
    void refreshThemeFromServer();
  }, [refreshThemeFromServer]);

  const updateThemePreference = useCallback(
    async (next: ThemePreference) => {
      setPreference(next);
      try {
        const persisted = await apiClient.setThemeSetting(next);
        setPreference(persisted);
        tabSync.broadcast({ type: 'theme_changed', theme: persisted });
      } catch {
        // Retain local CSS theme state even if settings save fails transiently.
      }
    },
    [tabSync],
  );

  return {
    preference,
    resolvedTheme,
    updateThemePreference,
    refreshThemeFromServer,
  };
}
