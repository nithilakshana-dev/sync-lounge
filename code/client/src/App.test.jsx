import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import CallOverlay from './components/CallOverlay';

const mocks = vi.hoisted(() => {
  const socket = {
    connected: false,
    on: vi.fn(),
    off: vi.fn(),
    emit: vi.fn(),
    connect: vi.fn(function connect() {
      this.connected = true;
    }),
    disconnect: vi.fn(function disconnect() {
      this.connected = false;
    }),
    timeout: vi.fn(() => ({ emit: vi.fn() })),
  };
  const peer = {
    id: 'test-peer-id',
    open: false,
    disconnected: false,
    destroyed: false,
    on: vi.fn(),
    off: vi.fn(),
    reconnect: vi.fn(),
    destroy: vi.fn(),
  };
  return {
    socket,
    peer,
    peerConstructor: vi.fn(function PeerConstructor() {
      return peer;
    }),
  };
});

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => mocks.socket),
}));

vi.mock('peerjs', () => ({
  default: mocks.peerConstructor,
}));

vi.mock('./components/ChatBox', () => ({
  default: ({ onStartCall }) => (
    <button type="button" onClick={() => onStartCall(false)}>
      Start test call
    </button>
  ),
}));
vi.mock('./components/MusicRoomModal', () => ({ default: () => null }));

const loggedInUser = {
  id: '4d38b56e-260a-4abe-8773-1d950e106432',
  username: 'test-user',
  tag_code: '1234',
  full_handle: 'test-user#1234',
  is_guest: true,
  theme: 'dark',
};

const response = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const defaultFetch = async (url) => {
  const requestUrl = String(url);
  if (requestUrl.endsWith('/health')) return response({ status: 'ok' });
  if (requestUrl.includes('/api/conversations/')) return response([]);
  if (requestUrl.endsWith('/api/turn-credentials')) {
    return response({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
  }
  if (requestUrl.includes('/api/users/search')) {
    return response({ user: null });
  }
  return response({ error: 'Unexpected test request.' }, 500);
};

function renderLoggedInApp() {
  localStorage.setItem('sync_lounge_user', JSON.stringify(loggedInUser));
  return render(<App />);
}

describe('Sync Lounge interaction feedback', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.socket.connected = false;
    mocks.peer.open = false;
    mocks.peer.id = 'test-peer-id';
    mocks.peer.disconnected = false;
    mocks.peer.destroyed = false;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(defaultFetch));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('times out guest creation, restores the button, and retries the same action', async () => {
    vi.useFakeTimers();
    let guestAttempts = 0;
    globalThis.fetch.mockImplementation((url, options = {}) => {
      if (String(url).endsWith('/health')) return Promise.resolve(response({ status: 'ok' }));
      if (String(url).endsWith('/api/auth/guest')) {
        guestAttempts += 1;
        if (guestAttempts === 1) {
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener(
              'abort',
              () => reject(options.signal.reason),
              { once: true }
            );
          });
        }
        return Promise.resolve(response({ error: 'Service unavailable.' }, 503));
      }
      return Promise.resolve(response([]));
    });

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue as Instant Guest' }));
    expect(screen.getAllByRole('button', { name: 'Connecting...' })[1]).toHaveAttribute(
      'aria-busy',
      'true'
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getAllByText('Waking server (Render cold start)...').length).toBeGreaterThan(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('request timed out');
    expect(screen.getByRole('button', { name: 'Continue as Instant Guest' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(guestAttempts).toBe(2);
    expect(screen.getByRole('button', { name: 'Continue as Instant Guest' })).toBeEnabled();
  });

  it('retries a timed-out login with the same submitted credentials', async () => {
    vi.useFakeTimers();
    const loginRequests = [];
    globalThis.fetch.mockImplementation((url, options = {}) => {
      if (String(url).endsWith('/health')) return Promise.resolve(response({ status: 'ok' }));
      if (String(url).endsWith('/api/auth/login')) {
        loginRequests.push(JSON.parse(options.body));
        if (loginRequests.length === 1) {
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener(
              'abort',
              () => reject(options.signal.reason),
              { once: true }
            );
          });
        }
        return Promise.resolve(response({ error: 'Service unavailable.' }, 503));
      }
      return Promise.resolve(response([]));
    });

    render(<App />);
    fireEvent.change(screen.getByPlaceholderText('e.g., sanjay'), {
      target: { value: 'qa-user' },
    });
    fireEvent.change(screen.getByPlaceholderText('Enter your password'), {
      target: { value: 'test-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Log In to Account' }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(12000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('request timed out');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(loginRequests).toEqual([
      { username: 'qa-user', password: 'test-password' },
      { username: 'qa-user', password: 'test-password' },
    ]);
  });

  it.each([
    ['login', '/api/auth/login', 'Log In to Account'],
    ['register', '/api/auth/register', 'Create Unique ID'],
  ])('completes a successful %s session', async (mode, endpoint, submitLabel) => {
    const requestBodies = [];
    globalThis.fetch.mockImplementation((url, options = {}) => {
      if (String(url).endsWith(endpoint)) {
        requestBodies.push(JSON.parse(options.body));
        return Promise.resolve(response(loggedInUser));
      }
      return Promise.resolve(defaultFetch(url));
    });

    render(<App />);
    if (mode === 'register') {
      fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    }
    fireEvent.change(screen.getByPlaceholderText('e.g., sanjay'), {
      target: { value: 'test-user' },
    });
    fireEvent.change(
      screen.getByPlaceholderText(
        mode === 'register' ? 'Create password (min 6 chars)' : 'Enter your password'
      ),
      { target: { value: 'secure-password' } }
    );
    fireEvent.click(screen.getByRole('button', { name: submitLabel }));

    expect(await screen.findByRole('heading', { name: 'Recent Conversations' }))
      .toBeInTheDocument();
    expect(requestBodies).toEqual([
      { username: 'test-user', password: 'secure-password' },
    ]);
    expect(JSON.parse(localStorage.getItem('sync_lounge_user'))).toMatchObject({
      id: loggedInUser.id,
      username: loggedInUser.username,
    });
  });

  it('debounces user search and offers retry before the no-match state', async () => {
    vi.useFakeTimers();
    let resolveSearch;
    let searchAttempts = 0;
    globalThis.fetch.mockImplementation((url) => {
      if (String(url).includes('/api/users/search')) {
        searchAttempts += 1;
        if (searchAttempts === 1) {
          return new Promise((resolve) => { resolveSearch = resolve; });
        }
        return Promise.resolve(response({ user: null }));
      }
      return defaultFetch(url);
    });
    renderLoggedInApp();
    const searchForm = screen.getByRole('search');
    const searchInput = screen.getByRole('textbox', { name: 'Search users' });
    fireEvent.change(searchInput, { target: { value: 'missing-user' } });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('/api/users/search'))).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(within(searchForm).getByText('Searching users...')).toBeInTheDocument();
    await act(async () => {
      resolveSearch(response({ error: 'Service unavailable.' }, 503));
      await Promise.resolve();
    });
    expect(within(searchForm).getByRole('alert')).toHaveTextContent('temporarily unavailable');

    fireEvent.click(within(searchForm).getByRole('button', { name: 'Retry' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(within(searchForm).getByRole('status')).toHaveTextContent(
      "No users found matching 'missing-user'"
    );
    expect(screen.queryByText("Search someone's unique username above to start a chat.")).toBeNull();
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('/api/users/search'))).toHaveLength(2);
  });

  it('aborts an in-flight search when the query changes', async () => {
    vi.useFakeTimers();
    const searchSignals = [];
    let resolveCurrentSearch;
    globalThis.fetch.mockImplementation((url, options = {}) => {
      if (String(url).includes('/api/users/search')) {
        searchSignals.push(options.signal);
        if (searchSignals.length === 1) {
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener(
              'abort',
              () => reject(options.signal.reason),
              { once: true }
            );
          });
        }
        return new Promise((resolve) => { resolveCurrentSearch = resolve; });
      }
      return defaultFetch(url);
    });

    renderLoggedInApp();
    const searchForm = screen.getByRole('search');
    const searchInput = screen.getByRole('textbox', { name: 'Search users' });
    fireEvent.change(searchInput, { target: { value: 'first-query' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(searchSignals).toHaveLength(1);

    fireEvent.change(searchInput, { target: { value: 'second-query' } });
    expect(searchSignals[0].aborted).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(searchSignals).toHaveLength(2);
    await act(async () => {
      resolveCurrentSearch(response({ user: null }));
      await Promise.resolve();
    });
    expect(within(searchForm).getByRole('status')).toHaveTextContent(
      "No users found matching 'second-query'"
    );
  });

  it('keeps search in error when a timed-out request and retry both fail', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    globalThis.fetch.mockImplementation((url, options = {}) => {
      if (String(url).includes('/api/users/search')) {
        attempts += 1;
        if (attempts === 1) {
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener(
              'abort',
              () => reject(options.signal.reason),
              { once: true }
            );
          });
        }
        return Promise.resolve(response({ error: 'Service unavailable.' }, 503));
      }
      return defaultFetch(url);
    });

    renderLoggedInApp();
    const searchForm = screen.getByRole('search');
    fireEvent.change(screen.getByRole('textbox', { name: 'Search users' }), {
      target: { value: 'missing-user' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10300);
    });
    expect(within(searchForm).getByRole('alert')).toHaveTextContent('request timed out');
    expect(within(searchForm).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(within(searchForm).queryByText(/No users found/)).toBeNull();

    fireEvent.click(within(searchForm).getByRole('button', { name: 'Retry' }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(attempts).toBe(2);
    expect(within(searchForm).getByRole('alert')).toHaveTextContent('temporarily unavailable');
    expect(within(searchForm).queryByText(/No users found/)).toBeNull();
  });

  it('labels icon-only account and call controls for assistive technology', async () => {
    renderLoggedInApp();
    expect(screen.getByRole('heading', { name: 'Recent Conversations' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log out' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy username' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('button', { name: 'Close modal' })).toBeInTheDocument();
    expect(screen.getByText(/Guest Session \(temporary\)/)).toBeInTheDocument();

    const { unmount } = render(
      <CallOverlay
        callState="connected"
        remoteUser={{ username: 'contact' }}
        isVideo={false}
        localStream={null}
        remoteStream={null}
        peerConnection={null}
        onAccept={() => {}}
        onReject={() => {}}
        onEnd={() => {}}
      />
    );
    expect(screen.getByRole('button', { name: 'Mute microphone' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mute speaker' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hang up call' })).toBeInTheDocument();
    unmount();
  });

  it('keeps quick-start dismissal persistent for the signed-in user', () => {
    renderLoggedInApp();
    expect(screen.getByRole('region', { name: 'Quick start' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    expect(screen.queryByRole('region', { name: 'Quick start' })).toBeNull();
    expect(
      localStorage.getItem(`synclounge_onboarding_dismissed_${loggedInUser.id}`)
    ).toBe('true');
  });

  it('registers the user room on every socket connection', () => {
    renderLoggedInApp();
    const connectHandler = mocks.socket.on.mock.calls.find(
      ([event]) => event === 'connect'
    )?.[1];
    expect(connectHandler).toEqual(expect.any(Function));

    act(() => {
      connectHandler();
      connectHandler();
    });

    expect(
      mocks.socket.emit.mock.calls.filter(([event]) => event === 'user:online')
    ).toEqual([
      ['user:online', { id: loggedInUser.id, peerId: null }],
      ['user:online', { id: loggedInUser.id, peerId: null }],
    ]);
  });

  it('handles incoming calls in the app shell and reports a decline', () => {
    renderLoggedInApp();
    const incomingHandler = mocks.socket.on.mock.calls.find(
      ([event]) => event === 'call:incoming'
    )?.[1];
    expect(incomingHandler).toEqual(expect.any(Function));

    act(() => {
      incomingHandler({
        callId: 'incoming-call',
        caller: { id: 'peer-id', username: 'contact' },
        peerId: 'remote-peer',
        isVideo: false,
      });
    });
    expect(screen.getByText(/Incoming Voice Call/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(screen.getByText('Call declined')).toBeInTheDocument();
    expect(mocks.socket.emit).toHaveBeenCalledWith('call:reject', {
      callId: 'incoming-call',
    });
  });

  it('stops local media tracks when an outgoing call is ended', async () => {
    vi.useFakeTimers();
    mocks.peer.open = true;
    mocks.peer.id = 'peer-test-user';
    const track = { enabled: false, stop: vi.fn() };
    const localStream = {
      getTracks: () => [track],
      getAudioTracks: () => [track],
      getVideoTracks: () => [],
    };
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn(async () => localStream) },
    });
    globalThis.fetch.mockImplementation((url) => {
      if (String(url).includes('/api/users/search')) {
        return Promise.resolve(response({
          user: { id: 'peer-user-id', username: 'contact' },
        }));
      }
      return Promise.resolve(defaultFetch(url));
    });

    renderLoggedInApp();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search users' }), {
      target: { value: 'contact' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open chat with contact' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start test call' }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.socket.emit).toHaveBeenCalledWith(
      'call:initiate',
      expect.objectContaining({ receiverId: 'peer-user-id' })
    );
    expect(screen.getByText('Ringing...')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Hang up call' }));
    expect(track.stop).toHaveBeenCalledOnce();
  });
});
