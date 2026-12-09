import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let readable = error.message || 'Cilad aan la filayn ayaa dhacday.';
    try {
      const parsed = JSON.parse(error.message) as {
        error?: string;
        operationType?: string;
      };
      if (parsed && parsed.error) {
        readable =
          parsed.operationType && parsed.error.toLowerCase().includes('permission')
            ? 'Ogolaanshaha akoonkaaga lama xaqiijin karin. Fadlan mar kale soo gal ama bogga dib u cusboonaysii.'
            : parsed.error;
      }
    } catch {
      // Keep plain error message
    }
    return { hasError: true, message: readable };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Studio boundary caught error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#090A0F] text-[#F1F3F9] flex items-center justify-center p-6">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#11131D] p-7 space-y-5 text-center">
            <div className="w-12 h-12 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6 text-amber-400" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-lg font-semibold text-white">
                Cilad Farsamo ayaa Dhacday
              </h1>
              <p className="text-xs text-[#9BA3BE] leading-relaxed">
                {this.state.message}
              </p>
            </div>
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: '' })}
                className="px-4 py-2 rounded-lg border border-white/12 bg-[#171A27] hover:bg-white/10 text-xs font-medium text-white whitespace-nowrap"
              >
                Isku day mar kale
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-xs font-semibold text-white whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Dib u fur Studio
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
