import { Component, type ErrorInfo, type ReactNode } from 'react';
import { APP_SCHEMA_VERSION } from '../../shared/limits.ts';
import type { BackupEnvelope, BoardDocument } from '../../shared/schema.ts';
import { triggerBlobDownload } from '../state/useBoardSession.ts';

interface ErrorBoundaryProps {
  children: ReactNode;
  boardId: string | null;
  boardTitle: string | null;
  getLastValidDocument: () => BoardDocument | null;
  onReset: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'Unexpected editor rendering error.',
    };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Kept in-memory cleanly without sending telemetry off-machine.
  }

  private handleEmergencyDownload = (): void => {
    const doc = this.props.getLastValidDocument();
    if (doc === null) {
      return;
    }
    const envelope: BackupEnvelope = {
      format: 'local-mindmap-backup',
      schemaVersion: APP_SCHEMA_VERSION,
      scope: 'single',
      exportedAt: Date.now(),
      boards: [
        {
          id: this.props.boardId ?? 'emergency-board',
          title: this.props.boardTitle ?? 'Emergency Mindmap Recovery',
          document: doc,
        },
      ],
    };
    const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, `emergency-recovery-${this.props.boardId ?? 'board'}.json`);
  };

  private handleRecover = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset();
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const hasRecoverableDoc = this.props.getLastValidDocument() !== null;
    return (
      <div className="canvas-workspace" style={{ padding: 24, overflowY: 'auto' }}>
        <div className="modal-card" style={{ margin: '32px auto' }}>
          <div className="modal-header">
            <h3>Editor Recovery Needed</h3>
          </div>
          <div className="modal-body">
            <div className="error-box">{this.state.errorMessage}</div>
            <p style={{ margin: 0 }}>
              Your last valid board snapshot is retained in memory. Download an emergency JSON
              backup or reload the editor view.
            </p>
          </div>
          <div className="modal-footer">
            {hasRecoverableDoc && (
              <button
                type="button"
                className="text-btn primary"
                onClick={this.handleEmergencyDownload}
              >
                Download Emergency .json
              </button>
            )}
            <button type="button" className="text-btn" onClick={this.handleRecover}>
              Reload Editor
            </button>
          </div>
        </div>
      </div>
    );
  }
}
