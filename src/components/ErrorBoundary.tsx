import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected application error.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('EchoMind ErrorBoundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
          <div className="max-w-lg w-full rounded-lg border border-red-200 bg-white p-6 space-y-3">
            <h1 className="text-base font-semibold text-slate-900">
              EchoMind encountered an error
            </h1>
            <p className="text-xs text-slate-600">
              A workspace or cloud persistence error was caught safely. You can reload to resume.
            </p>
            <pre className="rounded bg-slate-50 border border-slate-200 p-3 text-[11px] font-mono text-red-800 overflow-x-auto whitespace-pre-wrap">
              {this.state.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Reload EchoMind
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
