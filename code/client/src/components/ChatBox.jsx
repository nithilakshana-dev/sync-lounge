import { useState, useEffect, useRef } from 'react';
import { Send, Phone, Video, Music, Radio } from 'lucide-react';

export default function ChatBox({
  currentUser,
  activePeer,
  isPeerOnline,
  socket,
  apiUrl,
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

  return (
    <div className="flex-1 flex flex-col h-full bg-zinc-950">
      <header className="h-16 px-6 border-b border-zinc-800 flex items-center justify-between bg-zinc-900/50">
        <div className="flex items-center gap-3">
          <div className="relative">
            <div className="w-9 h-9 rounded-full bg-emerald-500/15 text-emerald-400 flex items-center justify-center font-bold text-sm">
              {activePeer.username[0].toUpperCase()}
            </div>
            <span
              className={`w-2.5 h-2.5 rounded-full border-2 border-zinc-900 absolute bottom-0 right-0 ${
                isPeerOnline ? 'bg-emerald-400' : 'bg-zinc-600'
              }`}
            />
          </div>
          <div>
            <h2 className="font-semibold text-sm">{activePeer.full_handle}</h2>
            <p className="text-xs text-zinc-400">
              {peerTyping ? (
                <span className="text-emerald-400">typing...</span>
              ) : isPeerOnline ? (
                'Online'
              ) : (
                'Offline'
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            title="Voice Call (Phase 3)"
            className="p-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-zinc-800 transition cursor-pointer"
          >
            <Phone className="w-4 h-4" />
          </button>
          <button
            title="Video Call (Phase 3)"
            className="p-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-zinc-800 transition cursor-pointer"
          >
            <Video className="w-4 h-4" />
          </button>
          <button
            title="Invite to Music Room (Phase 4)"
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 text-xs font-medium transition cursor-pointer"
          >
            <Music className="w-4 h-4" />
            <span>Music Room</span>
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-6 space-y-3">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs">
            <Radio className="w-6 h-6 mb-2 opacity-40" />
            Say hello to {activePeer.full_handle}!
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
        className="p-4 border-t border-zinc-800 bg-zinc-900/40 flex items-center gap-3"
      >
        <input
          type="text"
          placeholder={`Message ${activePeer.full_handle}...`}
          value={text}
          onChange={handleInputChange}
          className="flex-1 bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500"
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