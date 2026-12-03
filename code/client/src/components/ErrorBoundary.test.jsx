import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ErrorBoundary from './ErrorBoundary';

afterEach(() => vi.restoreAllMocks());

describe('ErrorBoundary', () => {
  it('shows a friendly fallback, records sanitized telemetry, and retries rendering', () => {
    let shouldThrow = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const telemetry = vi.spyOn(console, 'info').mockImplementation(() => {});

    function FlakyComponent() {
      if (shouldThrow) throw new Error('token=private-value');
      return <p>Realtime restored</p>;
    }

    render(
      <ErrorBoundary name="Chat" context="message">
        <FlakyComponent />
      </ErrorBoundary>
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Chat ran into a problem.');
    expect(screen.getByRole('button', { name: 'Reload app' })).toBeInTheDocument();
    expect(telemetry).toHaveBeenCalledWith(
      '[SyncLounge:telemetry]',
      expect.stringContaining('"event":"component.error"')
    );
    expect(telemetry.mock.calls[0][1]).not.toContain('private-value');

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Realtime restored')).toBeInTheDocument();
  });
});
