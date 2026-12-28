import React from 'react';

interface Props {
  children: React.ReactNode;
}

interface State {
  error: Error | null;
}

/** Prevent an uncaught render error from leaving a blank white screen. */
export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Render error', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-[#090C12] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#111622] border border-slate-800 rounded-xl p-8 space-y-4">
            <h1 className="font-display font-bold text-xl text-slate-50">
              Something went wrong
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              We hit an unexpected error while rendering this page. Your account and wallet
              data are safe. Reload to try again.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-sm font-semibold text-white"
            >
              Reload page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
