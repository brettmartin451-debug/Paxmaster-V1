import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import BrandLogo from './BrandLogo';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isQuotaError: boolean;
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    isQuotaError: false,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const raw = error?.message || 'An unexpected error occurred.';
    let friendly = raw;
    let isQuotaError = false;

    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.error === 'string') {
        friendly = parsed.error;
      }
    } catch {
      // Plain error message
    }

    const lower = friendly.toLowerCase();
    if (lower.includes('resource-exhausted') || lower.includes('quota')) {
      isQuotaError = true;
      friendly =
        'Cloud database daily quota has been reached. You can continue working locally or upgrade your Firebase plan.';
    } else if (lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
      friendly =
        'Cloud sync permission was denied for this action. Try signing out and signing back in with your Google account.';
    }

    return {
      hasError: true,
      errorMessage: friendly,
      isQuotaError,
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
          {this.state.isQuotaError && (
            <p className="mt-3 text-xs text-[var(--pm-ink-muted,#51607A)]">
              Manage Firebase usage limits in the{' '}
              <a
                href="https://console.firebase.google.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-[var(--pm-accent,#E04F26)]"
              >
                Firebase Console
              </a>
              .
            </p>
          )}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 min-h-[44px] px-5 rounded-xl bg-[var(--pm-primary,#14213D)] text-[var(--pm-primary-fg,#FFFFFF)] text-sm font-semibold inline-flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            Reload PaxMaster
          </button>
        </div>
      </div>
    );
  }
}
