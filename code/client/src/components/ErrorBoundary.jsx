import { Component } from 'react';
import { recordClientTelemetry } from '../lib/api';

export default class ErrorBoundary extends Component {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    recordClientTelemetry('component.error', {
      context: this.props.context || 'api',
      error,
      outcome: 'failure',
    });
    this.props.onError?.(error, info);
  }

  retry = () => this.setState({ hasError: false });

  reload = () => window.location.reload();

  render() {
    if (!this.state.hasError) return this.props.children;
    const componentName = this.props.name || 'This part of Sync Lounge';

    return (
      <section
        role="alert"
        aria-live="assertive"
        className="m-4 rounded-xl border border-red-500/30 bg-zinc-900 p-5 text-zinc-100"
      >
        <h2 className="text-sm font-semibold text-red-300">
          {componentName} ran into a problem.
        </h2>
        <p className="mt-1 text-xs text-zinc-400">
          Your other conversations are still available. Try again or reload the page.
        </p>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={this.retry}
            className="rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-zinc-950"
          >
            Try again
          </button>
          <button
            type="button"
            onClick={this.reload}
            className="rounded-lg bg-zinc-800 px-3 py-2 text-xs font-semibold text-zinc-100"
          >
            Reload app
          </button>
        </div>
      </section>
    );
  }
}
