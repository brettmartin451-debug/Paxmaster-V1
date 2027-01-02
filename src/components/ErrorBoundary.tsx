import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import BrandLogo from './BrandLogo';
import { formatUserFriendlyError } from '../utils/userErrors';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const friendly = formatUserFriendlyError(error, {
      action: 'Running PaxMaster',
      dataSafeHint: 'Your saved catalog data is safe.',
    });

    return {
      hasError: true,
      errorMessage: friendly,
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('PaxMaster ErrorBoundary caught error:', error, info);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[var(--pm-canvas,#FAF6EE)] text-[var(--pm-ink,#14213D)] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[var(--pm-surface,#FFFFFF)] border border-[var(--pm-border,#E5DDD0)] rounded-2xl p-6 shadow-sm text-center">
          <BrandLogo size="lg" className="mx-auto mb-3" />
          <div className="w-11 h-11 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center mx-auto text-amber-700">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <h1 className="mt-4 font-display text-lg font-bold">
            Something interrupted PaxMaster
          </h1>
          <p className="mt-2 text-sm text-[var(--pm-ink-muted,#51607A)] leading-relaxed">
            {this.state.errorMessage}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, errorMessage: '' })}
              className="min-h-[44px] px-5 rounded-xl bg-[var(--pm-primary,#14213D)] text-[var(--pm-primary-fg,#FFFFFF)] text-sm font-semibold inline-flex items-center gap-2"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] px-4 rounded-xl border border-[var(--pm-border,#E5DDD0)] bg-[var(--pm-surface,#FFFFFF)] text-[var(--pm-ink,#14213D)] text-sm font-semibold inline-flex items-center gap-2"
            >
              <RefreshCw className="w-4 h-4" />
              Reload PaxMaster
            </button>
          </div>
        </div>
      </div>
    );
  }
}
