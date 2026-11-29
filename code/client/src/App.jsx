import { useState, useEffect } from 'react';
import { io } from 'socket.io-client';
import { Headphones, Search, UserPlus, LogOut, Radio } from 'lucide-react';

const API_URL = 'http://localhost:5000';
const socket = io(API_URL, { autoConnect: false });

export default function App() {
  const [currentUser, setCurrentUser] = useState(() => {
    const saved = localStorage.getItem('sync_lounge_user');
    return saved ? JSON.parse(saved) : null;
  });
  const [usernameInput, setUsernameInput] = useState('');
  const [loading, setLoading] = useState(false);

  const [onlineUserIds, setOnlineUserIds] = useState([]);
  const [searchHandle, setSearchHandle] = useState('');
  const [searchError, setSearchError] = useState('');
  const [contacts, setContacts] = useState([]);
  const [activePeer, setActivePeer] = useState(null);

  useEffect(() => {
    if (!currentUser) return;

    socket.connect();
    socket.emit('user:online', currentUser.id);

    socket.on('presence:update', (ids) => {
      setOnlineUserIds(ids);
    });

    return () => {
      socket.off('presence:update');
      socket.disconnect();
    };
  }, [currentUser]);

  const handleStartSession = async (isGuest) => {
    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/users/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: isGuest ? 'Guest' : usernameInput,
          isGuest,
        }),
      });
      const user = await res.json();
      if (res.ok) {
        localStorage.setItem('sync_lounge_user', JSON.stringify(user));
        setCurrentUser(user);
      }
    } catch (err) {
      console.error('Failed to start session:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleSearchUser = async (e) => {
    e.preventDefault();
    setSearchError('');
    if (!searchHandle.trim()) return;

    try {
      const res = await fetch(
        `${API_URL}/api/users/search?handle=${encodeURIComponent(searchHandle)}`
      );
      const data = await res.json();
      if (!res.ok) {
        setSearchError(data.error || 'User not found');
        return;
      }
      if (data.id === currentUser.id) {
        setSearchError("That's your own ID!");
        return;
      }

      if (!contacts.some((c) => c.id === data.id)) {
        setContacts((prev) => [data, ...prev]);
      }
      setActivePeer(data);
      setSearchHandle('');
    } catch {
      setSearchError('Server unreachable');
    }
  };

  const handleLogout = () => {
    localStorage.removeItem('sync_lounge_user');
    setCurrentUser(null);
    setContacts([]);
    setActivePeer(null);
  };

  if (!currentUser) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-2xl p-8 shadow-2xl">
          <div className="flex items-center gap-3 mb-2">
            <div className="p-2.5 bg-emerald-500/10 text-emerald-400 rounded-xl">
              <Headphones className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight">Sync Lounge</h1>
          </div>
          <p className="text-zinc-400 text-sm mb-6">
            Private 1-on-1 chat, calls, and synchronized music rooms.
          </p>

          <div className="space-y-4">
            <div>
              <label className="block text-xs uppercase tracking-wider text-zinc-400 mb-1.5">
                Pick a Username
              </label>
              <input
                type="text"
                placeholder="e.g., nithi"
                value={usernameInput}
                onChange={(e) => setUsernameInput(e.target.value)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500"
              />
            </div>

            <button
              disabled={loading || !usernameInput.trim()}
              onClick={() => handleStartSession(false)}
              className="w-full bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 font-semibold py-3 rounded-xl transition cursor-pointer"
            >
              Create Handle
            </button>

            <div className="relative flex py-2 items-center">
              <div className="grow border-t border-zinc-800"></div>
              <span className="shrink mx-3 text-xs text-zinc-500">OR</span>
              <div className="grow border-t border-zinc-800"></div>
            </div>

            <button
              disabled={loading}
              onClick={() => handleStartSession(true)}
              className="w-full bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium py-3 rounded-xl transition cursor-pointer"
            >
              Continue as Instant Guest
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen bg-zinc-950 text-zinc-100 flex overflow-hidden">
      <aside className="w-80 bg-zinc-900 border-r border-zinc-800 flex flex-col">
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="font-semibold text-sm">{currentUser.full_handle}</span>
            </div>
            <span className="text-xs text-zinc-500">
              {currentUser.is_guest ? 'Guest Session' : 'Registered Handle'}
            </span>
          </div>
          <button
            onClick={handleLogout}
            title="Switch Account"
            className="p-2 text-zinc-400 hover:text-red-400 rounded-lg hover:bg-zinc-800 transition cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSearchUser} className="p-3 border-b border-zinc-800">
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-3" />
            <input
              type="text"
              placeholder="Find ID (e.g. Guest#4821)"
              value={searchHandle}
              onChange={(e) => setSearchHandle(e.target.value)}
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
            />
          </div>
          {searchError && (
            <p className="text-xs text-red-400 mt-1.5 px-1">{searchError}</p>
          )}
        </form>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {contacts.length === 0 ? (
            <div className="text-center text-zinc-500 text-xs mt-10 px-4">
              <UserPlus className="w-6 h-6 mx-auto mb-2 opacity-50" />
              Search someone&apos;s exact #tag above to start a private chat.
            </div>
          ) : (
            contacts.map((person) => {
              const isOnline = onlineUserIds.includes(person.id);
              const isSelected = activePeer?.id === person.id;
              return (
                <button
                  key={person.id}
                  onClick={() => setActivePeer(person)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-left transition cursor-pointer ${
                    isSelected ? 'bg-zinc-800 text-white' : 'hover:bg-zinc-800/50 text-zinc-300'
                  }`}
                >
                  <span className="text-sm font-medium">{person.full_handle}</span>
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isOnline ? 'bg-emerald-400' : 'bg-zinc-600'
                    }`}
                  />
                </button>
              );
            })
          )}
        </div>
      </aside>

      <main className="flex-1 flex flex-col items-center justify-center bg-zinc-950 p-6">
        {activePeer ? (
          <div className="text-center max-w-md">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-zinc-900 border border-zinc-800 text-xs text-zinc-400 mb-4">
              <Radio className="w-3.5 h-3.5 text-emerald-400" />
              Connected with {activePeer.full_handle}
            </div>
            <h2 className="text-xl font-semibold mb-2">Phase 1 Identity & Presence Ready</h2>
            <p className="text-sm text-zinc-400">
              Next up (Phase 2): Real-time 1-on-1 messages right here.
            </p>
          </div>
        ) : (
          <p className="text-zinc-500 text-sm">
            Select or search a user ID on the left to open a chat.
          </p>
        )}
      </main>
    </div>
  );
}