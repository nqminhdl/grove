import { Database, Download, Upload, X } from 'lucide-react';
import { useState } from 'react';
import { MAX_WORKSPACE_BACKUP_BYTES } from '../../shared/limits.ts';
import { BackupEnvelopeSchema, type ImportBackupResponse } from '../../shared/schema.ts';
import { apiClient, ApiClientError } from '../api/client.ts';
import { triggerBlobDownload } from '../state/useBoardSession.ts';

interface BackupModalProps {
  open: boolean;
  activeBoardId: string | null;
  activeBoardTitle: string | null;
  onClose: () => void;
  onBackupImported: (firstImportedId?: string) => Promise<void>;
}

export function BackupModal({
  open,
  activeBoardId,
  activeBoardTitle,
  onClose,
  onBackupImported,
}: BackupModalProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<ImportBackupResponse | null>(null);

  if (!open) {
    return null;
  }

  const handleExportSingleJson = async (): Promise<void> => {
    if (activeBoardId === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const envelope = await apiClient.exportJsonBackup(activeBoardId);
      const safeName = (activeBoardTitle ?? activeBoardId)
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
      triggerBlobDownload(blob, `${safeName || 'mindmap'}-backup.json`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export JSON backup.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportWorkspaceJson = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const envelope = await apiClient.exportJsonBackup();
      const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
      triggerBlobDownload(blob, 'mindmap-workspace-backup.json');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export workspace JSON backup.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportSqliteSnapshot = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const blob = await apiClient.downloadSqliteSnapshot();
      triggerBlobDownload(blob, 'mindmaps-snapshot.db');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download SQLite snapshot.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async (file: File | undefined): Promise<void> => {
    if (file === undefined || busy) return;
    setError(null);
    setImportResult(null);

    if (file.size > MAX_WORKSPACE_BACKUP_BYTES) {
      setError(`Backup file exceeds ${MAX_WORKSPACE_BACKUP_BYTES} byte limit.`);
      return;
    }

    setBusy(true);
    try {
      const raw = await file.text();
      const parsedJson = JSON.parse(raw) as unknown;
      const envelope = BackupEnvelopeSchema.parse(parsedJson);
      const res = await apiClient.importJsonBackup(envelope);
      setImportResult(res);
      await onBackupImported(res.imported[0]?.assignedId);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Invalid JSON backup archive.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Backup and restore">
      <div className="modal-card">
        <div className="modal-header">
          <h3>Local Backups &amp; Restore</h3>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="text-btn"
              disabled={busy || activeBoardId === null}
              onClick={() => void handleExportSingleJson()}
              data-testid="backup-export-single-json"
            >
              <Download size={14} />
              Current Board .json
            </button>
            <button
              type="button"
              className="text-btn"
              disabled={busy}
              onClick={() => void handleExportWorkspaceJson()}
              data-testid="backup-export-workspace-json"
            >
              <Download size={14} />
              Full Workspace .json
            </button>
            <button
              type="button"
              className="text-btn"
              disabled={busy}
              onClick={() => void handleExportSqliteSnapshot()}
              data-testid="backup-export-sqlite"
            >
              <Database size={14} />
              SQLite .db Snapshot
            </button>
          </div>

          <label className="field-label">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Upload size={14} /> Restore / Import .json Backup (non-overwriting)
            </span>
            <input
              type="file"
              accept=".json,application/json"
              disabled={busy}
              onChange={(e) => void handleImportFile(e.target.files?.[0])}
              data-testid="backup-import-json-input"
            />
          </label>

          {error !== null && (
            <div className="error-box" data-testid="backup-error">
              {error}
            </div>
          )}

          {importResult !== null && (
            <div className="warning-box" data-testid="backup-import-result">
              <strong>Imported {importResult.imported.length} board(s):</strong>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {importResult.imported.map((item) => (
                  <li key={item.assignedId}>
                    {item.title} ({item.assignedId})
                    {item.clonedFromCollision ? ' — cloned on ID collision' : ''}
                  </li>
                ))}
              </ul>
              {importResult.warnings.length > 0 && (
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {importResult.warnings.map((w, idx) => (
                    <li key={`${idx}-${w}`}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="text-btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
