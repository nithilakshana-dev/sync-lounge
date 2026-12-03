import { useState, useEffect, useRef, useReducer } from 'react';
import { ArrowLeft, Send, Phone, Video, Music, Radio } from 'lucide-react';
import { getErrorMessage, logClientError, requestJson } from '../lib/api';
import { historyStatusReducer } from '../lib/stateMachines';

const REACTION_EMOJIS = ['👍', '❤️', '😂', '🔥'];

function messageAliases(message) {
  return [
    message.id,
    message.clientTempId,
    message.client_temp_id,
    message.tempId,
  ]
    .filter((value) => value !== undefined && value !== null && value !== '')
    .map(String);
}

function mergeMessages(existing, incoming) {
  const merged = [...existing];
  const aliasIndexes = new Map();
  merged.forEach((message, index) => {
    messageAliases(message).forEach((alias) => aliasIndexes.set(alias, index));
  });

  incoming.forEach((message) => {
    const aliases = messageAliases(message);
    const existingIndex = aliases
      .map((alias) => aliasIndexes.get(alias))
      .find((index) => index !== undefined);
    if (existingIndex === undefined) {
      const index = merged.push(message) - 1;
      aliases.forEach((alias) => aliasIndexes.set(alias, index));
    } else {
      merged[existingIndex] = { ...merged[existingIndex], ...message };
      messageAliases(merged[existingIndex]).forEach((alias) =>
        aliasIndexes.set(alias, existingIndex)
      );
    }
  });
  return merged;
}

function formatMessageTimestamp(value) {
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return '';
  return timestamp.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function createClientTempId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function ChatBox({
  currentUser,
  activePeer,
  isPeerOnline,
  socket,
  apiUrl,
  onStartCall,
  onOpenMusicRoom,
  onBackToInbox,
  activeTheme = 'dark',
}) {
  const [messages, setMessages] = useState([]);
  const [historyStatus, setHistoryStatus] = useReducer(historyStatusReducer, 'loading');
  const [historyError, setHistoryError] = useState('');
  const [text, setText] = useState('');
  const [peerTyping, setPeerTyping] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [messageReactions, setMessageReactions] = useState({});
  const [sending, setSending] = useState(false);
  const bottomRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const shouldAutoScrollRef = useRef(true);
  const typingTimeoutRef = useRef(null);
  const peerTypingTimeoutRef = useRef(null);
  const retryHistoryRef = useRef(null);
  const receivedLiveMessageRef = useRef(false);

  useEffect(() => {
    if (!currentUser || !activePeer) return;

    let controller = new AbortController();
    receivedLiveMessageRef.current = false;
    const fetchHistory = (signal) => {
      setHistoryStatus('loading');
      setHistoryError('');
      requestJson(
        `${apiUrl}/api/messages/${currentUser.id}/${activePeer.id}`,
        { signal },
        { context: 'api' }
      )
        .then((data) => {
          if (!Array.isArray(data)) {
            throw new Error('Message history returned an invalid response.');
          }
          const history = data;
          setMessages((previous) => mergeMessages(previous, history));
          setHistoryStatus(
            history.length > 0 || receivedLiveMessageRef.current ? 'loaded' : 'empty'
          );
        })
        .catch((error) => {
          if (!signal?.aborted) {
            setHistoryStatus('error');
            setHistoryError(getErrorMessage(error, 'api'));
          }
        });
    };
    fetchHistory(controller.signal);
    const retryHistory = () => {
      controller.abort();
      controller = new AbortController();
      fetchHistory(controller.signal);
    };
    retryHistoryRef.current = retryHistory;
    return () => {
      controller.abort();
      retryHistoryRef.current = null;
    };
  }, [currentUser, activePeer, apiUrl]);

  useEffect(() => {
    const handleReceive = (msg) => {
      const isRelevant =
        (String(msg.sender_id) === String(currentUser.id) &&
          String(msg.receiver_id) === String(activePeer.id)) ||
        (String(msg.sender_id) === String(activePeer.id) &&
          String(msg.receiver_id) === String(currentUser.id));

      if (isRelevant) {
        receivedLiveMessageRef.current = true;
        const isMine = String(msg.sender_id) === String(currentUser.id);
        setMessages((previous) => mergeMessages(previous, [
          isMine ? { ...msg, deliveryState: 'sent' } : msg,
        ]));
        setHistoryStatus((status) => status === 'empty' ? 'loaded' : status);
        if (!isMine) {
          setLiveAnnouncement(`${activePeer.username}: ${msg.content}`);
          socket.emit('dm:read', {
            readerId: currentUser.id,
            senderId: activePeer.id,
          });
        }
      }
    };

    const handleTyping = ({ senderId, isTyping }) => {
      if (String(senderId) === String(activePeer.id)) {
        setPeerTyping(isTyping);
        clearTimeout(peerTypingTimeoutRef.current);
        if (isTyping) {
          peerTypingTimeoutRef.current = setTimeout(() => setPeerTyping(false), 1800);
        }
      }
    };

    const handleReaction = ({ messageId, emoji, active, userId, senderId, receiverId }) => {
      const currentConversation =
        (String(senderId) === String(currentUser.id) &&
          String(receiverId) === String(activePeer.id)) ||
        (String(senderId) === String(activePeer.id) &&
          String(receiverId) === String(currentUser.id));
      if (!currentConversation || !REACTION_EMOJIS.includes(emoji) ||
          typeof messageId !== 'string') return;
      setMessageReactions((previous) => {
        const reactions = { ...(previous[messageId] || {}) };
        const userIds = new Set(reactions[emoji] || []);
        if (active) userIds.add(String(userId));
        else userIds.delete(String(userId));
        if (userIds.size > 0) reactions[emoji] = [...userIds];
        else delete reactions[emoji];
        return { ...previous, [messageId]: reactions };
      });
    };

    const handleSeen = ({ readerId, senderId }) => {
      if (
        String(senderId) !== String(currentUser.id) ||
        String(readerId) !== String(activePeer.id)
      ) return;
      setMessages((previous) =>
        previous.map((message) =>
          String(message.sender_id) === String(currentUser.id) &&
          String(message.receiver_id) === String(readerId)
            ? { ...message, deliveryState: 'seen' }
            : message
        )
      );
    };

    socket.on('dm:receive', handleReceive);
    socket.on('dm:typing', handleTyping);
    socket.on('dm:reaction', handleReaction);
    socket.on('dm:seen', handleSeen);

    return () => {
      socket.off('dm:receive', handleReceive);
      socket.off('dm:typing', handleTyping);
      socket.off('dm:reaction', handleReaction);
      socket.off('dm:seen', handleSeen);
      clearTimeout(peerTypingTimeoutRef.current);
    };
  }, [socket, currentUser.id, activePeer.id]);

  useEffect(() => {
    const markConversationRead = () => {
      socket.emit('dm:read', {
        readerId: currentUser.id,
        senderId: activePeer.id,
      });
    };
    if (socket.connected) markConversationRead();
    socket.on('connect', markConversationRead);
    return () => socket.off('connect', markConversationRead);
  }, [socket, currentUser.id, activePeer.id]);

  useEffect(() => () => {
    clearTimeout(typingTimeoutRef.current);
    clearTimeout(peerTypingTimeoutRef.current);
    socket.emit('dm:typing', {
      senderId: currentUser.id,
      receiverId: activePeer.id,
      isTyping: false,
    });
  }, [socket, currentUser.id, activePeer.id]);

  useEffect(() => {
    if (shouldAutoScrollRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, peerTyping]);

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    shouldAutoScrollRef.current =
      container.scrollHeight - container.scrollTop - container.clientHeight < 80;
  };

  const handleInputChange = (e) => {
    const nextText = e.target.value;
    setText(nextText);

    socket.emit('dm:typing', {
      senderId: currentUser.id,
      receiverId: activePeer.id,
      isTyping: Boolean(nextText.trim()),
    });

    clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      socket.emit('dm:typing', {
        senderId: currentUser.id,
        receiverId: activePeer.id,
        isTyping: false,
      });
    }, 1200);
  };

  const sendMessage = (content, quotedMessage = replyTo, previousMessage = null) => {
    const cleanContent = content.trim();
    if (!cleanContent || sending) return;
    const clientTempId =
      previousMessage?.clientTempId || previousMessage?.id || createClientTempId();
    const retrying = Boolean(previousMessage);
    setMessages((previous) => mergeMessages(previous, [{
      ...previousMessage,
      id: previousMessage?.id || clientTempId,
      clientTempId,
      sender_id: currentUser.id,
      receiver_id: activePeer.id,
      content: cleanContent,
      created_at: previousMessage?.created_at || new Date().toISOString(),
      replyTo: quotedMessage || null,
      deliveryState: retrying ? 'retrying' : 'sending',
      deliveryError: '',
    }]));
    setSending(true);

    const failSend = (error) => {
      logClientError('message-send', error);
      setMessages((previous) =>
        previous.map((message) =>
          messageAliases(message).includes(String(clientTempId)) &&
          !['sent', 'seen'].includes(message.deliveryState)
            ? {
                ...message,
                deliveryState: 'failed',
                deliveryError: getErrorMessage(error, 'message'),
              }
            : message
        )
      );
      setSending(false);
    };

    if (!socket.connected) {
      failSend(new Error('Realtime connection unavailable'));
      return;
    }

    socket.timeout(12000).emit(
      'dm:send',
      {
        senderId: currentUser.id,
        receiverId: activePeer.id,
        content: cleanContent,
        clientTempId,
        replyTo: quotedMessage
          ? {
              id: quotedMessage.id,
              sender_id: quotedMessage.sender_id,
              content: quotedMessage.content,
            }
          : null,
      },
      (timeoutError, response) => {
        if (timeoutError || response?.error) {
          failSend(timeoutError || new Error('Message was rejected'));
          return;
        }

        setMessages((previous) =>
          previous.map((message) =>
            messageAliases(message).includes(String(clientTempId)) &&
            !['seen'].includes(message.deliveryState)
              ? { ...message, deliveryState: 'sent', deliveryError: '' }
              : message
          )
        );
        setText((current) => current.trim() === cleanContent ? '' : current);
        setReplyTo((current) =>
          current?.id === quotedMessage?.id ? null : current
        );
        setSending(false);
        socket.emit('dm:typing', {
          senderId: currentUser.id,
          receiverId: activePeer.id,
          isTyping: false,
        });
      }
    );
  };

  const handleSendMessage = (event) => {
    event.preventDefault();
    sendMessage(text);
  };

  const toggleReaction = (message, emoji) => {
    const userIds = messageReactions[message.id]?.[emoji] || [];
    socket.emit('dm:reaction', {
      senderId: currentUser.id,
      receiverId: activePeer.id,
      messageId: message.id,
      emoji,
      active: !userIds.includes(String(currentUser.id)),
    });
  };

  const quoteMessage = (message) => {
    setReplyTo({
      id: message.id,
      sender_id: message.sender_id,
      content: message.content,
    });
  };

  const isLight = activeTheme === 'light';
  const isMidnight = activeTheme === 'midnight';

  return (
    <div
      className={`flex-1 min-w-0 min-h-0 flex flex-col h-full transition-colors duration-200 ${
        isLight
          ? 'bg-zinc-50 text-zinc-900'
          : isMidnight
          ? 'bg-black text-zinc-100'
          : 'bg-zinc-950 text-zinc-100'
      }`}
    >
      <header
        className={`min-h-16 px-3 sm:px-6 py-2 border-b flex flex-wrap items-center justify-between gap-2 ${
          isLight
            ? 'bg-white border-zinc-200'
            : isMidnight
            ? 'bg-zinc-950 border-zinc-900'
            : 'bg-zinc-900/50 border-zinc-800'
        }`}
      >
        <div className="min-w-0 flex flex-1 items-center gap-2 sm:gap-3">
          <button
            onClick={onBackToInbox}
            aria-label="Back to inbox"
            className="md:hidden shrink-0 p-2 -ml-2 rounded-lg text-zinc-400 hover:text-emerald-500 transition cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="relative">
            <div className="w-9 h-9 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center font-bold text-sm">
              {activePeer.username[0].toUpperCase()}
            </div>
            <span
              className={`w-2.5 h-2.5 rounded-full border-2 ${
                isLight ? 'border-white' : 'border-zinc-900'
              } absolute bottom-0 right-0 ${
                isPeerOnline ? 'bg-emerald-400' : 'bg-zinc-500'
              }`}
            />
          </div>
          <div className="min-w-0">
            <h2 className="truncate font-semibold text-sm">{activePeer.username}</h2>
            <p className="text-xs text-zinc-500" role="status" aria-live="polite">
              {peerTyping ? (
                <span className="text-emerald-500 font-medium">typing...</span>
              ) : 'Direct message'}
            </p>
          </div>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              isPeerOnline
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-zinc-700/70 text-zinc-400'
            }`}
          >
            {isPeerOnline ? 'Online' : 'Offline'}
          </span>
        </div>

        <div className="max-w-full flex shrink-0 flex-wrap items-center justify-end gap-1 sm:gap-2">
          <button
            onClick={() => onStartCall(false)}
            disabled={!isPeerOnline}
            title={isPeerOnline ? 'Start Voice Call' : 'User is offline'}
            aria-label="Start voice call"
            aria-describedby="peer-actions-help"
            className={`p-2.5 rounded-xl border transition cursor-pointer disabled:opacity-40 ${
              isLight
                ? 'bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border-zinc-200'
                : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border-zinc-800'
            }`}
          >
            <Phone className="w-4 h-4" />
          </button>
          <button
            onClick={() => onStartCall(true)}
            disabled={!isPeerOnline}
            title={isPeerOnline ? 'Start Video Call' : 'User is offline'}
            aria-label="Start video call"
            aria-describedby="peer-actions-help"
            className={`p-2.5 rounded-xl border transition cursor-pointer disabled:opacity-40 ${
              isLight
                ? 'bg-zinc-100 hover:bg-zinc-200 text-zinc-700 border-zinc-200'
                : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border-zinc-800'
            }`}
          >
            <Video className="w-4 h-4" />
          </button>
          <button
            onClick={onOpenMusicRoom}
            disabled={!isPeerOnline}
            title={isPeerOnline ? 'Invite to Music Room' : 'User is offline'}
            aria-label="Invite to music room"
            aria-describedby="peer-actions-help"
            className="flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-40 text-emerald-500 border border-emerald-500/20 text-xs font-medium transition cursor-pointer"
          >
            <Music className="w-4 h-4" />
            <span className="hidden sm:inline">Invite to Room</span>
          </button>
        </div>
        <p id="peer-actions-help" className="w-full text-right text-[11px] text-zinc-500">
          {isPeerOnline
            ? 'Start a voice or video call, or open a synchronized music room.'
            : 'Call and music room controls are disabled while this user is offline.'}
        </p>
      </header>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <div
        ref={messagesContainerRef}
        onScroll={handleMessagesScroll}
        className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 space-y-3"
      >
        {historyStatus === 'loading' && (
          <div role="status" className="flex items-center justify-center gap-2 py-4 text-xs text-zinc-400">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-zinc-600 border-t-emerald-400" />
            Loading messages...
          </div>
        )}
        {historyStatus === 'error' && (
          <div role="alert" className="rounded-lg bg-red-950/70 p-3 text-xs text-red-300">
            <p>{historyError}</p>
            <button
              type="button"
              onClick={() => retryHistoryRef.current?.()}
              className="mt-1 font-semibold underline underline-offset-2"
            >
              Retry
            </button>
          </div>
        )}
        {historyStatus === 'empty' && messages.length === 0 ? (
          <div
            role="status"
            className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs"
          >
            <Radio className="w-6 h-6 mb-2 opacity-40" />
            Say hello to {activePeer.username}!
          </div>
        ) : null}
        {messages.map((msg) => {
            const isMine = String(msg.sender_id) === String(currentUser.id);
            const deliveryState = isMine ? msg.deliveryState || 'sent' : '';
            const timestamp = formatMessageTimestamp(msg.created_at);
            return (
              <div
                key={msg.clientTempId || msg.id}
                className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-md px-4 py-2.5 rounded-2xl text-sm leading-relaxed ${
                    isMine
                      ? 'bg-emerald-500 text-zinc-950 font-medium rounded-br-sm'
                      : isLight
                      ? 'bg-white text-zinc-900 border border-zinc-200 rounded-bl-sm shadow-xs'
                      : 'bg-zinc-900 text-zinc-100 border border-zinc-800 rounded-bl-sm'
                  }`}
                >
                  {msg.replyTo && (
                    <div className="mb-2 rounded-lg border-l-2 border-emerald-400/70 bg-black/10 px-2.5 py-1.5 text-xs">
                      <p className="font-semibold opacity-80">
                        {String(msg.replyTo.sender_id) === String(currentUser.id)
                          ? currentUser.username
                          : activePeer.username}
                      </p>
                      <p className="truncate opacity-75">{msg.replyTo.content}</p>
                    </div>
                  )}
                  <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    {REACTION_EMOJIS.map((emoji) => {
                      const userIds = messageReactions[msg.id]?.[emoji] || [];
                      const selected = userIds.includes(String(currentUser.id));
                      return (
                        <button
                          key={emoji}
                          type="button"
                          aria-label={`React ${emoji}`}
                          aria-pressed={selected}
                          onClick={() => toggleReaction(msg, emoji)}
                          className={`rounded-full border px-1.5 py-0.5 text-xs ${
                            selected
                              ? 'border-emerald-400/60 bg-emerald-500/15'
                              : 'border-transparent bg-black/10'
                          }`}
                        >
                          {emoji}{userIds.length > 0 ? ` ${userIds.length}` : ''}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => quoteMessage(msg)}
                      aria-label={`Reply to message from ${isMine ? 'you' : activePeer.username}`}
                      className="rounded-full px-2 py-0.5 text-[11px] text-current opacity-70 hover:opacity-100"
                    >
                      Reply
                    </button>
                  </div>
                  {(timestamp || isMine) && (
                    <div className="mt-2 flex flex-wrap items-center justify-end gap-2 text-[10px] opacity-75">
                      {timestamp && (
                        <time dateTime={msg.created_at} aria-label={`Sent at ${timestamp}`}>
                          {timestamp}
                        </time>
                      )}
                      {isMine && (
                        <span>
                          {deliveryState === 'sending' && 'Sending…'}
                          {deliveryState === 'retrying' && 'Retrying…'}
                          {deliveryState === 'failed' && 'Failed'}
                          {deliveryState === 'seen' && 'Seen'}
                          {deliveryState === 'sent' && 'Sent'}
                        </span>
                      )}
                    </div>
                  )}
                  {deliveryState === 'failed' && (
                    <div role="alert" className="mt-1 flex items-center justify-end gap-2 text-[11px] text-red-700">
                      <span>{msg.deliveryError || 'Message failed to send.'}</span>
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => sendMessage(msg.content, msg.replyTo, msg)}
                        className="font-semibold underline underline-offset-2 disabled:opacity-50"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={handleSendMessage}
        className={`relative p-4 border-t ${
          isLight
            ? 'bg-white border-zinc-200'
            : 'bg-zinc-900/40 border-zinc-800'
        }`}
      >
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            {replyTo && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs">
                <p className="min-w-0 truncate text-zinc-400">
                  Replying to {replyTo.sender_id === currentUser.id ? 'yourself' : activePeer.username}:{' '}
                  <span className="text-zinc-200">{replyTo.content}</span>
                </p>
                <button
                  type="button"
                  aria-label="Cancel reply"
                  onClick={() => setReplyTo(null)}
                  className="shrink-0 rounded px-1 text-zinc-400 hover:text-white"
                >
                  ×
                </button>
              </div>
            )}
            <input
              type="text"
              placeholder={`Message ${activePeer.username}...`}
              value={text}
              onChange={handleInputChange}
              aria-label={`Message ${activePeer.username}`}
              aria-describedby="send-message-help"
              disabled={sending}
              className={`w-full border rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500 ${
                isLight
                  ? 'bg-zinc-100 border-zinc-200 text-zinc-900'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-100'
              }`}
            />
          </div>
          <button
            type="submit"
            disabled={!text.trim() || sending}
            aria-label="Send message"
            title={!text.trim() ? 'Type a message to enable Send' : 'Send message'}
            aria-busy={sending}
            aria-describedby="send-message-help"
            className="p-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 transition cursor-pointer"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
        <span id="send-message-help" className="sr-only">
          {!text.trim() ? 'Type a message to enable Send.' : 'Send this message to your contact.'}
        </span>
      </form>
    </div>
  );
}