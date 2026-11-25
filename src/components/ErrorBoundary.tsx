import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from '../firebase';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  details: string | null;
  isQuotaError: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      message: '',
      details: null,
      isQuotaError: false,
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const raw = error.message || 'An unexpected application error occurred.';
    let parsedMessage = raw;
    let details: string | null = null;

    try {
      const parsed = JSON.parse(raw) as {
        error?: string;
        operationType?: string;
        path?: string;
      };
      if (parsed.error) {
        parsedMessage = parsed.error;
        details = `Operation: ${parsed.operationType || 'unknown'} on ${parsed.path || 'database'}`;
      }
    } catch {
      // Plain error message
    }

    const isQuotaError = parsedMessage.toLowerCase().includes('quota exceeded');

    return {
      hasError: true,
      message: parsedMessage,
      details,
      isQuotaError,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('DataClean AI ErrorBoundary caught:', error, info.componentStack);
  }

  handleReload = (): void => {
    this.setState({ hasError: false, message: '', details: null, isQuotaError: false });
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white border border-slate-200 rounded-xl p-8">
            <div className="flex items-start gap-4">
              <div className="w-10 h-10 rounded-lg bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="text-lg font-semibold text-slate-900">
                  Something interrupted the workspace
                </h1>
                <p className="mt-2 text-sm text-slate-600 break-words">
                  {this.state.message}
                </p>
                {this.state.details && (
                  <p className="mt-2 text-xs font-mono text-slate-500">
                    {this.state.details}
                  </p>
                )}
                {this.state.isQuotaError && (
                  <div className="mt-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1.5">
                    <p>
                      Your Cloud Firestore free-tier daily quota has been reached and resets tomorrow.
                    </p>
                    <a
                      href={`https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/firestore/databases/${FIRESTORE_DATABASE_ID}/data?openUpgradeDialog=true`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-block font-medium underline"
                    >
                      Open Firebase Console Database Settings
                    </a>
                  </div>
                )}
                <div className="mt-6">
                  <button
                    type="button"
                    onClick={this.handleReload}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Reload Workspace
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
