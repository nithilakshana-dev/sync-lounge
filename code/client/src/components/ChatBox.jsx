import { useState, useEffect, useRef } from 'react';
import { ArrowLeft, Send, Phone, Video, Music, Radio } from 'lucide-react';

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
  const [text, setText] = useState('');
  const [peerTyping, setPeerTyping] = useState(false);
  const bottomRef = useRef(null);
  const typingTimeoutRef = useRef(null);

  useEffect(() => {
    if (!currentUser || !activePeer) return;

    fetch(`${apiUrl}/api/messages/${currentUser.id}/${activePeer.id}`)
      .then((res) => res.json())
      .then((data) => setMessages(Array.isArray(data) ? data : []))
      .catch((err) => console.error('History load failed:', err));
  }, [currentUser, activePeer, apiUrl]);

  useEffect(() => {
    const handleReceive = (msg) => {
      const isRelevant =
        (msg.sender_id === currentUser.id && msg.receiver_id === activePeer.id) ||
        (msg.sender_id === activePeer.id && msg.receiver_id === currentUser.id);

      if (isRelevant) {
        setMessages((prev) =>
          prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]
        );
      }
    };

    const handleTyping = ({ senderId, isTyping }) => {
      if (senderId === activePeer.id) {
        setPeerTyping(isTyping);
      }
    };

    socket.on('dm:receive', handleReceive);
    socket.on('dm:typing', handleTyping);

    return () => {
      socket.off('dm:receive', handleReceive);
      socket.off('dm:typing', handleTyping);
    };
  }, [socket, currentUser.id, activePeer.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, peerTyping]);

  const handleInputChange = (e) => {
    setText(e.target.value);

    socket.emit('dm:typing', {
      senderId: currentUser.id,
      receiverId: activePeer.id,
      isTyping: true,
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

  const handleSendMessage = (e) => {
    e.preventDefault();
    if (!text.trim()) return;

    socket.emit('dm:send', {
      senderId: currentUser.id,
      receiverId: activePeer.id,
      content: text,
    });

    socket.emit('dm:typing', {
      senderId: currentUser.id,
      receiverId: activePeer.id,
      isTyping: false,
    });

    setText('');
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
            <p className="text-xs text-zinc-500">
              {peerTyping ? (
                <span className="text-emerald-500 font-medium">typing...</span>
              ) : isPeerOnline ? (
                'Online'
              ) : (
                'Offline'
              )}
            </p>
          </div>
        </div>

        <div className="max-w-full flex shrink-0 flex-wrap items-center justify-end gap-1 sm:gap-2">
          <button
            onClick={() => onStartCall(false)}
            disabled={!isPeerOnline}
            title={isPeerOnline ? 'Start Voice Call' : 'User is offline'}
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
            title={isPeerOnline ? 'Start Synchronized Music Room' : 'User is offline'}
            className="flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3.5 py-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-40 text-emerald-500 border border-emerald-500/20 text-xs font-medium transition cursor-pointer"
          >
            <Music className="w-4 h-4" />
            <span className="hidden sm:inline">Music Room</span>
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6 space-y-3">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs">
            <Radio className="w-6 h-6 mb-2 opacity-40" />
            Say hello to {activePeer.username}!
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = msg.sender_id === currentUser.id;
            return (
              <div
                key={msg.id}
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
                  {msg.content}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={handleSendMessage}
        className={`p-4 border-t flex items-center gap-3 ${
          isLight
            ? 'bg-white border-zinc-200'
            : 'bg-zinc-900/40 border-zinc-800'
        }`}
      >
        <input
          type="text"
          placeholder={`Message ${activePeer.username}...`}
          value={text}
          onChange={handleInputChange}
          className={`flex-1 border rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500 ${
            isLight
              ? 'bg-zinc-100 border-zinc-200 text-zinc-900'
              : 'bg-zinc-900 border-zinc-800 text-zinc-100'
          }`}
        />
        <button
          type="submit"
          disabled={!text.trim()}
          className="p-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 transition cursor-pointer"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
}