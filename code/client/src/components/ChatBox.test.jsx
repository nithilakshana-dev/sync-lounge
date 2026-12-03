import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatBox from './ChatBox';

const currentUser = { id: 'user-a', username: 'Alice' };
const activePeer = { id: 'user-b', username: 'Bob' };
const originalScrollIntoView = Element.prototype.scrollIntoView;

describe('ChatBox realtime interactions', () => {
  let handlers;
  let emitted;
  let socket;

  beforeEach(() => {
    handlers = new Map();
    emitted = [];
    Element.prototype.scrollIntoView = vi.fn();
    socket = {
      connected: true,
      on: vi.fn((event, handler) => handlers.set(event, handler)),
      off: vi.fn(),
      emit: vi.fn((event, payload) => emitted.push([event, payload])),
      timeout: vi.fn(() => ({
        emit: vi.fn((event, payload, acknowledge) => {
          emitted.push([event, payload]);
          handlers.get('dm:receive')?.({
            id: 'message-new',
            sender_id: currentUser.id,
            receiver_id: activePeer.id,
            content: payload.content,
            replyTo: payload.replyTo,
          });
          acknowledge(null, { ok: true });
        }),
      })),
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => [],
    })));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Element.prototype.scrollIntoView = originalScrollIntoView;
  });

  it('sends typing and quote-reply events and syncs allowed reactions', () => {
    render(
      <ChatBox
        currentUser={currentUser}
        activePeer={activePeer}
        isPeerOnline
        socket={socket}
        apiUrl="http://api.test"
        onStartCall={() => {}}
        onOpenMusicRoom={() => {}}
        onBackToInbox={() => {}}
      />
    );
    expect(screen.getByText('Online')).toBeInTheDocument();

    act(() => {
      handlers.get('dm:receive')({
        id: 'message-old',
        sender_id: activePeer.id,
        receiver_id: currentUser.id,
        content: 'Could you check this?',
      });
    });

    const input = screen.getByRole('textbox', { name: 'Message Bob' });
    fireEvent.change(input, { target: { value: 'typing now' } });
    expect(emitted).toContainEqual([
      'dm:typing',
      { senderId: currentUser.id, receiverId: activePeer.id, isTyping: true },
    ]);

    act(() => {
      handlers.get('dm:typing')({ senderId: activePeer.id, isTyping: true });
    });
    expect(screen.getByText('typing...')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reply to message from Bob' }));
    fireEvent.change(input, { target: { value: 'Yes, I will.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    const sentMessage = emitted.find(([event]) => event === 'dm:send')[1];
    expect(sentMessage).toMatchObject({
      content: 'Yes, I will.',
      replyTo: {
        id: 'message-old',
        sender_id: activePeer.id,
        content: 'Could you check this?',
      },
    });
    expect(screen.getAllByText('Could you check this?').length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getAllByRole('button', { name: 'React 👍' })[0]);
    act(() => {
      handlers.get('dm:reaction')({
        messageId: 'message-old',
        emoji: '👍',
        active: true,
        userId: currentUser.id,
        senderId: currentUser.id,
        receiverId: activePeer.id,
      });
    });
    expect(screen.getAllByRole('button', { name: 'React 👍' })[0]).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(emitted).toContainEqual([
      'dm:reaction',
      {
        senderId: currentUser.id,
        receiverId: activePeer.id,
        messageId: 'message-old',
        emoji: '👍',
        active: true,
      },
    ]);
  });

  it('keeps the empty state hidden while history loads and deduplicates live history', async () => {
    let resolveHistory;
    globalThis.fetch.mockImplementation(() => new Promise((resolve) => {
      resolveHistory = resolve;
    }));

    render(
      <ChatBox
        currentUser={currentUser}
        activePeer={activePeer}
        isPeerOnline
        socket={socket}
        apiUrl="http://api.test"
        onStartCall={() => {}}
        onOpenMusicRoom={() => {}}
        onBackToInbox={() => {}}
      />
    );
    expect(screen.getByText('Loading messages...').closest('[role="status"]')).toBeInTheDocument();
    expect(screen.queryByText('Say hello to Bob!')).toBeNull();

    act(() => {
      handlers.get('dm:receive')({
        id: 'message-shared',
        clientTempId: 'message-temp',
        sender_id: activePeer.id,
        receiver_id: currentUser.id,
        content: 'One copy only',
      });
    });

    await act(async () => {
      resolveHistory({
        ok: true,
        status: 200,
        json: async () => [{
          id: 'message-shared',
          sender_id: activePeer.id,
          receiver_id: currentUser.id,
          content: 'One copy only',
        }],
      });
      await Promise.resolve();
    });

    expect(screen.queryByText('Loading messages...')).toBeNull();
    expect(screen.getAllByText('One copy only')).toHaveLength(1);
    expect(screen.queryByText('Say hello to Bob!')).toBeNull();
  });

  it('marks a failed message retrying and seen after a read receipt', () => {
    let attempts = 0;
    socket.timeout.mockImplementation(() => ({
      emit: vi.fn((event, payload, acknowledge) => {
        if (event !== 'dm:send') return;
        attempts += 1;
        emitted.push([event, payload]);
        if (attempts === 1) {
          acknowledge(new Error('Temporary failure'));
          return;
        }
        handlers.get('dm:receive')?.({
          id: 'message-retried',
          clientTempId: payload.clientTempId,
          sender_id: currentUser.id,
          receiver_id: activePeer.id,
          content: payload.content,
        });
        acknowledge(null, { ok: true });
      }),
    }));

    render(
      <ChatBox
        currentUser={currentUser}
        activePeer={activePeer}
        isPeerOnline
        socket={socket}
        apiUrl="http://api.test"
        onStartCall={() => {}}
        onOpenMusicRoom={() => {}}
        onBackToInbox={() => {}}
      />
    );

    fireEvent.change(screen.getByRole('textbox', { name: 'Message Bob' }), {
      target: { value: 'Please retry me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Your message could not be sent.');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(attempts).toBe(2);
    expect(screen.getByText('Sent')).toBeInTheDocument();

    act(() => {
      handlers.get('dm:seen')({ readerId: activePeer.id, senderId: currentUser.id });
    });
    expect(screen.getByText('Seen')).toBeInTheDocument();
  });
});
