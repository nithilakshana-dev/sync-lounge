import { useState, useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import Peer from 'peerjs';
import {
  Headphones,
  Search,
  UserPlus,
  LogOut,
  Settings,
  Copy,
  Check,
  Lock,
  User,
} from 'lucide-react';
import ChatBox from './components/ChatBox';
import ProfileModal from './components/ProfileModal';
import CallOverlay from './components/CallOverlay';

const API_URL = 'http://localhost:5000';
const socket = io(API_URL, { autoConnect: false });

export default function App() {
  const [currentUser, setCurrentUser] = useState(() => {
    const saved = localStorage.getItem('sync_lounge_user');
    return saved ? JSON.parse(saved) : null;
  });

  const [authMode, setAuthMode] = useState('login');
  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [loading, setLoading] = useState(false);

  const [onlineUserIds, setOnlineUserIds] = useState([]);
  const [searchHandle, setSearchHandle] = useState('');
  const [searchError, setSearchError] = useState('');
  const [contacts, setContacts] = useState([]);
  const [unreadFromIds, setUnreadFromIds] = useState([]);
  const [activePeer, setActivePeer] = useState(null);
  const activePeerRef = useRef(null);

  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  // WebRTC / PeerJS states
  const peerInstanceRef = useRef(null);
  const activeMediaCallRef = useRef(null);
  const [myPeerId, setMyPeerId] = useState('');
  const [callState, setCallState] = useState(null);
  const [callRemoteUser, setCallRemoteUser] = useState(null);
  const [isVideoCall, setIsVideoCall] = useState(false);
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);

  useEffect(() => {
    activePeerRef.current = activePeer;
    if (activePeer) {
      setUnreadFromIds((prev) => prev.filter((id) => id !== activePeer.id));
    }
  }, [activePeer]);

  const cleanupCall = () => {
    if (activeMediaCallRef.current) {
      activeMediaCallRef.current.close();
      activeMediaCallRef.current = null;
    }
    setLocalStream((prev) => {
      prev?.getTracks().forEach((t) => t.stop());
      return null;
    });
    setRemoteStream(null);
    setCallState(null);
    setCallRemoteUser(null);
  };

  // Load existing DM conversations from database on login
  useEffect(() => {
    if (!currentUser) return;

    fetch(`${API_URL}/api/conversations/${currentUser.id}`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) {
          setContacts(data);
        }
      })
      .catch((err) => console.error('Failed to load conversations:', err));
  }, [currentUser]);

  useEffect(() => {
    if (!currentUser) return;

    socket.connect();
    socket.emit('user:online', currentUser.id);

    const peer = new Peer();
    peerInstanceRef.current = peer;

    peer.on('open', (id) => {
      setMyPeerId(id);
    });

    peer.on('call', (incomingCall) => {
      activeMediaCallRef.current = incomingCall;
      setLocalStream((currentLocal) => {
        incomingCall.answer(currentLocal);
        return currentLocal;
      });
      incomingCall.on('stream', (stream) => {
        setRemoteStream(stream);
        setCallState('connected');
      });
      incomingCall.on('close', cleanupCall);
    });

    socket.on('presence:update', (ids) => {
      setOnlineUserIds(ids);
    });

    // Auto-add incoming sender to sidebar + mark unread if chat isn't currently open
    socket.on('dm:incoming_contact', ({ sender, lastMessage }) => {
      setContacts((prev) => {
        const filtered = prev.filter((c) => c.id !== sender.id);
        return [{ ...sender, lastMessage }, ...filtered];
      });

      if (activePeerRef.current?.id !== sender.id) {
        setUnreadFromIds((prev) =>
          prev.includes(sender.id) ? prev : [...prev, sender.id]
        );
      }
    });

    // Also update lastMessage preview when sending a message
    socket.on('dm:receive', (msg) => {
      const peerId =
        msg.sender_id === currentUser.id ? msg.receiver_id : msg.sender_id;
      setContacts((prev) =>
        prev.map((c) => (c.id === peerId ? { ...c, lastMessage: msg.content } : c))
      );
    });

    socket.on('call:incoming', ({ caller, isVideo }) => {
      setCallRemoteUser(caller);
      setIsVideoCall(isVideo);
      setCallState('incoming');
    });

    socket.on('call:accepted', ({ receiverPeerId }) => {
      setLocalStream((currentLocal) => {
        if (peerInstanceRef.current && currentLocal) {
          const mediaCall = peerInstanceRef.current.call(receiverPeerId, currentLocal);
          activeMediaCallRef.current = mediaCall;
          mediaCall.on('stream', (stream) => {
            setRemoteStream(stream);
            setCallState('connected');
          });
          mediaCall.on('close', cleanupCall);
        }
        return currentLocal;
      });
    });

    socket.on('call:rejected', () => {
      alert('Call was declined.');
      cleanupCall();
    });

    socket.on('call:ended', () => {
      cleanupCall();
    });

    socket.on('call:unavailable', ({ reason }) => {
      alert(reason || 'User is unavailable');
      cleanupCall();
    });

    return () => {
      socket.off('presence:update');
      socket.off('dm:incoming_contact');
      socket.off('dm:receive');
      socket.off('call:incoming');
      socket.off('call:accepted');
      socket.off('call:rejected');
      socket.off('call:ended');
      socket.off('call:unavailable');
      peer.destroy();
      socket.disconnect();
    };
  }, [currentUser]);

  const handleStartCall = async (withVideo) => {
    if (!activePeer || !myPeerId) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: withVideo,
      });
      setLocalStream(stream);
      setIsVideoCall(withVideo);
      setCallRemoteUser(activePeer);
      setCallState('calling');

      socket.emit('call:initiate', {
        caller: {
          id: currentUser.id,
          username: currentUser.username,
          full_handle: currentUser.full_handle,
        },
        receiverId: activePeer.id,
        peerId: myPeerId,
        isVideo: withVideo,
      });
    } catch {
      alert('Could not access microphone/camera. Please check browser permissions.');
    }
  };

  const handleAcceptCall = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: isVideoCall,
      });
      setLocalStream(stream);
      setCallState('connected');

      socket.emit('call:accept', {
        callerId: callRemoteUser.id,
        receiverPeerId: myPeerId,
      });
    } catch {
      alert('Could not access microphone/camera.');
      handleRejectCall();
    }
  };

  const handleRejectCall = () => {
    if (callRemoteUser) {
      socket.emit('call:reject', { callerId: callRemoteUser.id });
    }
    cleanupCall();
  };

  const handleEndCall = () => {
    if (callRemoteUser) {
      socket.emit('call:end', { targetUserId: callRemoteUser.id });
    }
    cleanupCall();
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    setLoading(true);

    const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/register';

    try {
      const res = await fetch(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: usernameInput,
          password: passwordInput,
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        setAuthError(data.error || 'Authentication failed');
        return;
      }

      localStorage.setItem('sync_lounge_user', JSON.stringify(data));
      setCurrentUser(data);
      setUsernameInput('');
      setPasswordInput('');
    } catch {
      setAuthError('Cannot reach server. Make sure backend is running.');
    } finally {
      setLoading(false);
    }
  };

  const handleGuestLogin = async () => {
    setAuthError('');
    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/auth/guest`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Guest login failed');
        return;
      }
      localStorage.setItem('sync_lounge_user', JSON.stringify(data));
      setCurrentUser(data);
    } catch {
      setAuthError('Cannot reach server.');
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
        setSearchError("That's your own account!");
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

  const handleUpdateUser = (updatedUser) => {
    localStorage.setItem('sync_lounge_user', JSON.stringify(updatedUser));
    setCurrentUser(updatedUser);
  };

  const handleCopyMyId = () => {
    navigator.clipboard.writeText(currentUser.username);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1800);
  };

  const handleLogout = () => {
    cleanupCall();
    localStorage.removeItem('sync_lounge_user');
    setCurrentUser(null);
    setContacts([]);
    setUnreadFromIds([]);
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

          <div className="grid grid-cols-2 bg-zinc-950 p-1 rounded-xl border border-zinc-800 mb-5">
            <button
              type="button"
              onClick={() => {
                setAuthMode('login');
                setAuthError('');
              }}
              className={`py-2 text-xs font-semibold rounded-lg transition cursor-pointer ${
                authMode === 'login'
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Log In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('register');
                setAuthError('');
              }}
              className={`py-2 text-xs font-semibold rounded-lg transition cursor-pointer ${
                authMode === 'register'
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Create Account
            </button>
          </div>

          {authError && (
            <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
              {authError}
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <div>
              <label className="block text-xs uppercase tracking-wider text-zinc-400 mb-1.5">
                Unique Username
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-zinc-500 absolute left-3.5 top-3.5" />
                <input
                  type="text"
                  placeholder="e.g., sanjay"
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  required
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-10 pr-4 py-3 text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs uppercase tracking-wider text-zinc-400 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-zinc-500 absolute left-3.5 top-3.5" />
                <input
                  type="password"
                  placeholder={
                    authMode === 'register' ? 'Create password (min 6 chars)' : 'Enter your password'
                  }
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  required
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-10 pr-4 py-3 text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || !usernameInput.trim() || !passwordInput}
              className="w-full bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 font-semibold py-3 rounded-xl transition cursor-pointer"
            >
              {loading
                ? 'Please wait...'
                : authMode === 'login'
                ? 'Log In to Account'
                : 'Create Unique ID'}
            </button>
          </form>

          <div className="relative flex py-4 items-center">
            <div className="grow border-t border-zinc-800"></div>
            <span className="shrink mx-3 text-xs text-zinc-500">OR</span>
            <div className="grow border-t border-zinc-800"></div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={handleGuestLogin}
            className="w-full bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium py-3 rounded-xl transition cursor-pointer text-sm"
          >
            Continue as Instant Guest
          </button>
        </div>
      </div>
    );
  }

  const themeClasses =
    currentUser?.theme === 'light'
      ? 'bg-zinc-100 text-zinc-900'
      : currentUser?.theme === 'midnight'
      ? 'bg-black text-zinc-100'
      : 'bg-zinc-950 text-zinc-100';

  return (
    <div className={`h-screen flex overflow-hidden ${themeClasses}`}>
      <aside className="w-80 bg-zinc-900 border-r border-zinc-800 flex flex-col text-zinc-100">
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="font-semibold text-sm">{currentUser.username}</span>
              <span className="text-xs text-zinc-500">#{currentUser.tag_code}</span>
              <button
                onClick={handleCopyMyId}
                title="Copy Username"
                className="p-1 text-zinc-400 hover:text-emerald-400 rounded transition cursor-pointer"
              >
                {copiedId ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
            <span className="text-xs text-zinc-500 block truncate max-w-[170px]">
              {currentUser.bio || (currentUser.is_guest ? 'Guest Session' : 'Verified Account')}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={() => setIsProfileOpen(true)}
              title="Profile & Settings"
              className="p-2 text-zinc-400 hover:text-emerald-400 rounded-lg hover:bg-zinc-800 transition cursor-pointer"
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              onClick={handleLogout}
              title="Log Out"
              className="p-2 text-zinc-400 hover:text-red-400 rounded-lg hover:bg-zinc-800 transition cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSearchUser} className="p-3 border-b border-zinc-800">
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-3" />
            <input
              type="text"
              placeholder="Search username (e.g. sanjay)"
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
              Search someone&apos;s unique username above to start a chat.
            </div>
          ) : (
            contacts.map((person) => {
              const isOnline = onlineUserIds.includes(person.id);
              const isSelected = activePeer?.id === person.id;
              const hasUnread = unreadFromIds.includes(person.id);
              return (
                <button
                  key={person.id}
                  onClick={() => setActivePeer(person)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-left transition cursor-pointer ${
                    isSelected ? 'bg-zinc-800 text-white' : 'hover:bg-zinc-800/50 text-zinc-300'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{person.username}</span>
                      {hasUnread && (
                        <span className="px-1.5 py-0.5 text-[10px] font-bold bg-emerald-500 text-zinc-950 rounded-full">
                          NEW
                        </span>
                      )}
                    </div>
                    {person.lastMessage && (
                      <p className="text-xs text-zinc-500 truncate mt-0.5">
                        {person.lastMessage}
                      </p>
                    )}
                  </div>
                  <span
                    className={`w-2 h-2 shrink-0 rounded-full ${
                      isOnline ? 'bg-emerald-400' : 'bg-zinc-600'
                    }`}
                  />
                </button>
              );
            })
          )}
        </div>
      </aside>

      <main className="flex-1 flex flex-col">
        {activePeer ? (
          <ChatBox
            currentUser={currentUser}
            activePeer={activePeer}
            isPeerOnline={onlineUserIds.includes(activePeer.id)}
            socket={socket}
            apiUrl={API_URL}
            onStartCall={handleStartCall}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <p className="text-zinc-500 text-sm">
              Select or search a username on the left to open a chat.
            </p>
          </div>
        )}
      </main>

      {isProfileOpen && (
        <ProfileModal
          currentUser={currentUser}
          onClose={() => setIsProfileOpen(false)}
          onUpdateUser={handleUpdateUser}
          apiUrl={API_URL}
        />
      )}

      <CallOverlay
        callState={callState}
        remoteUser={callRemoteUser}
        isVideo={isVideoCall}
        localStream={localStream}
        remoteStream={remoteStream}
        onAccept={handleAcceptCall}
        onReject={handleRejectCall}
        onEnd={handleEndCall}
      />
    </div>
  );
}