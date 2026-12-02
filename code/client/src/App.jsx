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
import MusicRoomModal from './components/MusicRoomModal';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const normalizeUserId = (id) => String(id).toLowerCase();
const socket = io(API_URL, { autoConnect: false });
const signalingUrl = new URL(API_URL, window.location.origin);
const FALLBACK_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];
const PEER_CONFIG = {
  host: signalingUrl.hostname,
  port: Number(signalingUrl.port || (signalingUrl.protocol === 'https:' ? 443 : 80)),
  path: '/peerjs',
  secure: signalingUrl.protocol === 'https:',
  config: {
    iceServers: FALLBACK_ICE_SERVERS,
    iceCandidatePoolSize: 10,
  },
};
const MEDIA_RETRY_MS = 5000;

const getIceServers = async () => {
  try {
    const response = await fetch(`${API_URL}/api/turn-credentials`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) {
      throw new Error(`TURN credentials endpoint responded with HTTP ${response.status}`);
    }

    const { iceServers } = await response.json();
    const validIceServers =
      Array.isArray(iceServers) &&
      iceServers.length > 0 &&
      iceServers.every(
        (server) =>
          server &&
          (typeof server.urls === 'string' ||
            (Array.isArray(server.urls) &&
              server.urls.length > 0 &&
              server.urls.every((url) => typeof url === 'string')))
      );
    if (!validIceServers) {
      throw new Error('TURN credentials endpoint returned an invalid ICE server list');
    }
    return iceServers;
  } catch (error) {
    console.warn('Using STUN fallback after TURN credential lookup failed:', error);
    return FALLBACK_ICE_SERVERS;
  }
};

const getCallStream = async (video) => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video });
  stream.getTracks().forEach((track) => { track.enabled = true; });
  return stream;
};

const configuredPeerConnections = new WeakSet();

const monitorIceConnection = (peerConnection) => {
  if (!peerConnection) return () => {};

  let restartAttempted = false;
  const handleIceStateChange = () => {
    if (
      restartAttempted ||
      !['disconnected', 'failed'].includes(peerConnection.iceConnectionState)
    ) return;

    restartAttempted = true;
    if (typeof peerConnection.restartIce !== 'function') {
      console.warn('ICE restart is not supported by this browser.');
      return;
    }

    try {
      peerConnection.restartIce();
    } catch (error) {
      console.warn('Could not restart the ICE connection:', error);
    }
  };

  peerConnection.addEventListener('iceconnectionstatechange', handleIceStateChange);
  handleIceStateChange();
  return () => {
    peerConnection.removeEventListener(
      'iceconnectionstatechange',
      handleIceStateChange
    );
  };
};

// PeerJS 1.5.5 can deliver ICE candidates before its remote SDP is installed.
const configureMediaCall = (mediaCall) => {
  const pendingCandidates = [];
  const handleMessage = mediaCall.handleMessage.bind(mediaCall);
  mediaCall.handleMessage = (message) => {
    if (message.payload?.candidate && !mediaCall.peerConnection?.remoteDescription) {
      pendingCandidates.push(message);
      return;
    }
    handleMessage(message);
  };

  const negotiator = mediaCall._negotiator;
  const handleSDP = negotiator.handleSDP.bind(negotiator);
  negotiator.handleSDP = async (...args) => {
    await handleSDP(...args);
    if (!mediaCall.peerConnection?.remoteDescription) return;
    pendingCandidates.splice(0).forEach(handleMessage);
  };

  const attachTrackFallback = () => {
    const peerConnection = mediaCall.peerConnection;
    if (!peerConnection || configuredPeerConnections.has(peerConnection)) return;
    configuredPeerConnections.add(peerConnection);
    let streamlessMedia;
    peerConnection.addEventListener('track', (event) => {
      if (event.streams[0]) return;
      streamlessMedia ??= new MediaStream();
      streamlessMedia.addTrack(event.track);
      mediaCall.addStream(streamlessMedia);
    });
  };

  const answer = mediaCall.answer.bind(mediaCall);
  mediaCall.answer = (...args) => {
    const result = answer(...args);
    attachTrackFallback();
    return result;
  };
  attachTrackFallback();
};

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

  const [unreadCounts, setUnreadCounts] = useState(() => {
    const saved = localStorage.getItem('sync_lounge_unread');
    return saved ? JSON.parse(saved) : {};
  });

  const [activePeer, setActivePeer] = useState(null);
  const activePeerRef = useRef(null);

  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [previewTheme, setPreviewTheme] = useState(null);
  const [copiedId, setCopiedId] = useState(false);

  const peerInstanceRef = useRef(null);
  const peerInitializationRef = useRef(null);
  const activeMediaCallRef = useRef(null);
  const localStreamRef = useRef(null);
  const callRef = useRef(null);
  const exitTimerRef = useRef(null);

  const userId = currentUser?.id;
  const [callState, setCallState] = useState(null);
  const [callRemoteUser, setCallRemoteUser] = useState(null);
  const [isVideoCall, setIsVideoCall] = useState(false);
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [peerConnection, setPeerConnection] = useState(null);

  // Phase 4: Music Room States
  const [musicRoomId, setMusicRoomId] = useState(null);
  const [musicPeer, setMusicPeer] = useState(null);
  const [incomingMusicInvite, setIncomingMusicInvite] = useState(null);

  const ensurePeerReady = async () => {
    if (!peerInstanceRef.current && peerInitializationRef.current) {
      await peerInitializationRef.current;
    }
    const peer = peerInstanceRef.current;
    if (!peer || peer.destroyed) throw new Error('Call service is not initialized.');
    if (peer.disconnected) peer.reconnect();

    if (peer.open && peer.id) return peer.id;

    return new Promise((resolve, reject) => {
      let completed = false;
      const finish = (error, peerId) => {
        if (completed) return;
        completed = true;
        clearTimeout(timeout);
        peer.off('open', handleOpen);
        peer.off('error', handleError);
        if (error) {
          reject(error);
        } else {
          resolve(peerId);
        }
      };
      const handleOpen = (peerId) => finish(null, peerId);
      const handleError = (error) => finish(error);
      const timeout = setTimeout(
        () => finish(new Error('Timed out reconnecting the call service.')),
        15000
      );

      peer.on('open', handleOpen);
      peer.on('error', handleError);
      if (peer.open && peer.id) handleOpen(peer.id);
    });
  };

  useEffect(() => {
    localStorage.setItem('sync_lounge_unread', JSON.stringify(unreadCounts));
  }, [unreadCounts]);

  useEffect(() => {
    activePeerRef.current = activePeer;
    if (activePeer) {
      setUnreadCounts((prev) => {
        if (!prev[activePeer.id]) return prev;
        const copy = { ...prev };
        delete copy[activePeer.id];
        return copy;
      });
    }
  }, [activePeer]);

  const closeMediaCall = () => {
    const mediaCall = activeMediaCallRef.current;
    activeMediaCallRef.current = null;
    mediaCall?.close();
    setRemoteStream(null);
    setPeerConnection(null);
  };

  const cleanupCall = (animateExit = true) => {
    const call = callRef.current;
    callRef.current = null;
    clearTimeout(exitTimerRef.current);
    clearTimeout(call?.retryTimer);
    closeMediaCall();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    setLocalStream(null);

    if (animateExit && call?.phase !== 'incoming') {
      setCallState('ending');
      exitTimerRef.current = setTimeout(() => {
        setCallState(null);
        setCallRemoteUser(null);
      }, 480);
    } else {
      setCallState(null);
      setCallRemoteUser(null);
    }
  };

  const watchMediaCall = (call, mediaCall) => {
    activeMediaCallRef.current = mediaCall;
    configureMediaCall(mediaCall);
    let monitoredPeerConnection = null;
    let removeIceMonitor = () => {};
    const attachIceMonitor = () => {
      const currentPeerConnection = mediaCall.peerConnection;
      if (currentPeerConnection && currentPeerConnection !== monitoredPeerConnection) {
        removeIceMonitor();
        monitoredPeerConnection = currentPeerConnection;
        removeIceMonitor = monitorIceConnection(currentPeerConnection);
      }
    };
    attachIceMonitor();
    call.hasRemoteTracks = false;
    mediaCall.on('stream', (stream) => {
      if (activeMediaCallRef.current !== mediaCall || !stream?.getTracks().length) return;
      call.hasRemoteTracks = true;
      setRemoteStream(stream);
    });
    mediaCall.on('close', () => {
      removeIceMonitor();
      if (activeMediaCallRef.current !== mediaCall) return;
      call.hasRemoteTracks = false;
      setRemoteStream(null);
    });
    return attachIceMonitor;
  };

  const hasConnectedMedia = (call) => {
    const iceState = activeMediaCallRef.current?.peerConnection?.iceConnectionState;
    return call.hasRemoteTracks && (iceState === 'connected' || iceState === 'completed');
  };

  const beginMediaAttempt = async (call, attempt) => {
    call.attempt = attempt;
    try {
      await ensurePeerReady();
      if (callRef.current !== call || call.attempt !== attempt) return;
      const peer = peerInstanceRef.current;
      const stream = localStreamRef.current;
      if (!peer?.open || !stream) return;

      closeMediaCall();
      stream.getTracks().forEach((track) => {
        track.enabled = true;
      });
      const mediaCall = peer.call(call.remotePeerId, stream, {
        metadata: { callId: call.id, attempt },
      });
      if (!mediaCall) return;
      watchMediaCall(call, mediaCall);
      setPeerConnection(mediaCall.peerConnection);
    } catch (error) {
      console.warn('Could not start call media:', error);
    }
  };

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
    if (!userId) return;

    const handleOnlineUsers = (ids) => {
      if (Array.isArray(ids)) {
        setOnlineUserIds(ids.map(normalizeUserId));
      }
    };
    const handleUserOnline = ({ userId }) => {
      const normalizedId = normalizeUserId(userId);
      setOnlineUserIds((prev) =>
        prev.includes(normalizedId) ? prev : [...prev, normalizedId]
      );
    };
    const handleUserOffline = ({ userId }) => {
      const normalizedId = normalizeUserId(userId);
      setOnlineUserIds((prev) => prev.filter((id) => id !== normalizedId));
    };
    let peer = null;
    let cancelled = false;
    const registerPeer = () => {
      if (socket.connected) {
        socket.emit('user:online', {
          id: userId,
          peerId: peer?.open ? peer.id : null,
        });
      }
    };
    const handleConnect = () => {
      registerPeer();
      socket.emit('get-online-users');
    };
    const handleDisconnect = () => {
      if (callRef.current) cleanupCall(false);
    };
    const initializePeer = async () => {
      const iceServers = await getIceServers();
      if (cancelled) return null;

      peer = new Peer(undefined, {
        ...PEER_CONFIG,
        config: {
          ...PEER_CONFIG.config,
          iceServers,
        },
      });
      peerInstanceRef.current = peer;
      peer.on('open', registerPeer);
      peer.on('disconnected', registerPeer);
      peer.on('error', (error) => console.warn('Call signaling:', error));
      peer.on('call', (incomingCall) => {
        const call = callRef.current;
        const stream = localStreamRef.current;
        const { callId, attempt } = incomingCall.metadata || {};
        if (!call?.readyToAnswer || !stream || call.id !== callId ||
            call.remotePeerId !== incomingCall.peer || ![1, 2].includes(attempt) ||
            attempt <= (call.attempt || 0)) {
          incomingCall.close();
          return;
        }

        call.attempt = attempt;
        closeMediaCall();
        const attachIceMonitor = watchMediaCall(call, incomingCall);
        stream.getTracks().forEach((track) => {
          track.enabled = true;
        });
        incomingCall.answer(stream);
        attachIceMonitor();
        setPeerConnection(incomingCall.peerConnection);
      });
      return peer;
    };

    socket.on('online-users', handleOnlineUsers);
    socket.on('presence:update', handleOnlineUsers);
    socket.on('user-online', handleUserOnline);
    socket.on('user-offline', handleUserOffline);
    socket.on('connect', handleConnect);

    socket.on('disconnect', handleDisconnect);

    socket.on('dm:incoming_contact', ({ sender, lastMessage }) => {
      setContacts((prev) => {
        const filtered = prev.filter((c) => c.id !== sender.id);
        return [{ ...sender, lastMessage }, ...filtered];
      });
    });

    socket.on('dm:receive', (msg) => {
      const isIncoming = msg.receiver_id === userId;
      const peerId = isIncoming ? msg.sender_id : msg.receiver_id;

      setContacts((prev) =>
        prev.map((c) => (c.id === peerId ? { ...c, lastMessage: msg.content } : c))
      );

      if (isIncoming && activePeerRef.current?.id !== msg.sender_id) {
        setUnreadCounts((prev) => ({
          ...prev,
          [msg.sender_id]: (prev[msg.sender_id] || 0) + 1,
        }));
      }
    });

    socket.on('call:incoming', ({ callId, caller, peerId, isVideo }) => {
      if (callRef.current) {
        socket.emit('call:reject', { callId });
        return;
      }
      clearTimeout(exitTimerRef.current);
      callRef.current = { id: callId, phase: 'incoming', remotePeerId: peerId };
      setCallRemoteUser(caller);
      setIsVideoCall(isVideo);
      setCallState('incoming');
    });

    socket.on('call:accepted', ({ callId, peerId }) => {
      const call = callRef.current;
      if (call?.id !== callId || !['calling', 'accepting'].includes(call.phase)) return;
      const isCaller = call.phase === 'calling';

      call.phase = 'connected';
      call.remotePeerId = peerId;
      setCallState('connected');

      if (isCaller) {
        beginMediaAttempt(call, 1);
        call.retryTimer = setTimeout(() => {
          if (!hasConnectedMedia(call)) beginMediaAttempt(call, 2);
        }, MEDIA_RETRY_MS);
      }
    });

    socket.on('call:rejected', ({ callId }) => {
      if (callRef.current?.id !== callId) return;
      cleanupCall(true);
      alert('Call was declined.');
    });

    socket.on('call:ended', ({ callId }) => {
      if (callRef.current?.id === callId) cleanupCall(true);
    });

    socket.on('call:unavailable', ({ callId, reason }) => {
      if (callRef.current?.id !== callId) return;
      cleanupCall(false);
      alert(reason || 'User is unavailable');
    });

    socket.on('music:invited', ({ host, roomId }) => {
      setIncomingMusicInvite({ host, roomId });
    });

    const peerInitialization = initializePeer();
    peerInitializationRef.current = peerInitialization;
    peerInitialization.catch((error) => {
      if (!cancelled) {
        console.error('Could not initialize the call service:', error);
      }
    });
    socket.connect();

    return () => {
      cancelled = true;
      socket.off('online-users', handleOnlineUsers);
      socket.off('presence:update', handleOnlineUsers);
      socket.off('user-online', handleUserOnline);
      socket.off('user-offline', handleUserOffline);
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('dm:incoming_contact');
      socket.off('dm:receive');
      socket.off('call:incoming');
      socket.off('call:accepted');
      socket.off('call:rejected');
      socket.off('call:ended');
      socket.off('call:unavailable');
      socket.off('music:invited');
      cleanupCall(false);
      if (peerInitializationRef.current === peerInitialization) {
        peerInitializationRef.current = null;
      }
      if (peerInstanceRef.current === peer) {
        peerInstanceRef.current = null;
      }
      peer?.destroy();
      socket.disconnect();
    };
  }, [userId]);

  const prepareCallMedia = async (call, video) => {
    const stream = await getCallStream(video);
    try {
      await ensurePeerReady();
      if (callRef.current !== call) return false;
      if (!socket.connected) throw new Error('Call signaling disconnected.');
      localStreamRef.current = stream;
      setLocalStream(stream);
      return true;
    } finally {
      if (localStreamRef.current !== stream) {
        stream.getTracks().forEach((track) => track.stop());
      }
    }
  };

  const handleStartCall = async (withVideo) => {
    if (!activePeer || callRef.current) return;
    clearTimeout(exitTimerRef.current);
    const call = { id: crypto.randomUUID(), phase: 'preparing' };
    callRef.current = call;

    try {
      if (!await prepareCallMedia(call, withVideo)) return;
      call.phase = 'calling';
      setIsVideoCall(withVideo);
      setCallRemoteUser(activePeer);
      setCallState('calling');

      socket.emit('call:initiate', {
        callId: call.id,
        caller: {
          id: currentUser.id,
          username: currentUser.username,
          full_handle: currentUser.full_handle,
        },
        receiverId: activePeer.id,
        isVideo: withVideo,
      });
    } catch (error) {
      if (callRef.current !== call) return;
      cleanupCall(false);
      alert(error.message || 'Could not start the call.');
    }
  };

  const handleAcceptCall = async () => {
    const call = callRef.current;
    if (call?.phase !== 'incoming') return;
    call.phase = 'accepting';

    try {
      if (!await prepareCallMedia(call, isVideoCall)) return;
      // The PeerJS offer can arrive before the Socket.IO acceptance echo.
      call.readyToAnswer = true;
      socket.emit('call:accepted', {
        callId: call.id,
        to: callRemoteUser.id,
        peerId: peerInstanceRef.current.id,
      });
    } catch (error) {
      if (callRef.current !== call) return;
      handleRejectCall();
      alert(error.message || 'Could not accept the call.');
    }
  };

  const handleRejectCall = () => {
    const call = callRef.current;
    if (!call) return;
    socket.emit(call.readyToAnswer ? 'call:end' : 'call:reject', { callId: call.id });
    cleanupCall(false);
  };

  const handleEndCall = () => {
    const call = callRef.current;
    if (!call) return;
    socket.emit('call:end', { callId: call.id });
    cleanupCall(true);
  };

  const handleOpenMusicRoom = () => {
    if (!activePeer) return;
    const roomId = `lounge-${[currentUser.id, activePeer.id].sort().join('-')}`;
    setMusicPeer(activePeer);
    setMusicRoomId(roomId);
    socket.emit('music:invite', {
      host: { id: currentUser.id, username: currentUser.username },
      receiverId: activePeer.id,
      roomId,
    });
  };

  const handleAcceptMusicInvite = () => {
    if (!incomingMusicInvite) return;
    setMusicPeer(incomingMusicInvite.host);
    setMusicRoomId(incomingMusicInvite.roomId);
    setIncomingMusicInvite(null);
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
    setPreviewTheme(null);
  };

  const handleCopyMyId = () => {
    navigator.clipboard.writeText(currentUser.username);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1800);
  };

  const handleLogout = () => {
    cleanupCall(false);
    localStorage.removeItem('sync_lounge_user');
    setCurrentUser(null);
    setContacts([]);
    setUnreadCounts({});
    setActivePeer(null);
    setPreviewTheme(null);
    setMusicRoomId(null);
    setMusicPeer(null);
  };

  if (!currentUser) {
    return (
      <div className="auth-viewport min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center p-4">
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

  const activeTheme = previewTheme || currentUser?.theme || 'dark';
  const isLight = activeTheme === 'light';
  const isMidnight = activeTheme === 'midnight';
  const isUserOnline = (userId) =>
    onlineUserIds.includes(normalizeUserId(userId));

  return (
    <div
      className={`app-viewport flex overflow-hidden overflow-x-hidden transition-colors duration-200 ${
        isLight
          ? 'bg-zinc-100 text-zinc-900'
          : isMidnight
          ? 'bg-black text-zinc-100'
          : 'bg-zinc-950 text-zinc-100'
      }`}
    >
      <aside
        className={`w-full md:w-80 shrink-0 min-h-0 border-r flex flex-col transition-colors duration-200 ${
          activePeer ? 'hidden md:flex' : 'flex'
        } ${
          isLight
            ? 'bg-white border-zinc-200 text-zinc-900'
            : isMidnight
            ? 'bg-zinc-950 border-zinc-900 text-zinc-100'
            : 'bg-zinc-900 border-zinc-800 text-zinc-100'
        }`}
      >
        <div
          className={`p-4 border-b flex items-center justify-between ${
            isLight ? 'border-zinc-200' : 'border-zinc-800'
          }`}
        >
          <div>
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="font-semibold text-sm">{currentUser.username}</span>
              <span className="text-xs text-zinc-500">#{currentUser.tag_code}</span>
              <button
                onClick={handleCopyMyId}
                title="Copy Username"
                className="p-1 text-zinc-400 hover:text-emerald-500 rounded transition cursor-pointer"
              >
                {copiedId ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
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
              className={`p-2 text-zinc-400 hover:text-emerald-500 rounded-lg transition cursor-pointer ${
                isLight ? 'hover:bg-zinc-100' : 'hover:bg-zinc-800'
              }`}
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              onClick={handleLogout}
              title="Log Out"
              className={`p-2 text-zinc-400 hover:text-red-400 rounded-lg transition cursor-pointer ${
                isLight ? 'hover:bg-zinc-100' : 'hover:bg-zinc-800'
              }`}
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form
          onSubmit={handleSearchUser}
          className={`p-3 border-b ${isLight ? 'border-zinc-200' : 'border-zinc-800'}`}
        >
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-3" />
            <input
              type="text"
              placeholder="Search username (e.g. sanjay)"
              value={searchHandle}
              onChange={(e) => setSearchHandle(e.target.value)}
              className={`w-full border rounded-xl pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-emerald-500 ${
                isLight
                  ? 'bg-zinc-100 border-zinc-200 text-zinc-900'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-100'
              }`}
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
              const isOnline = isUserOnline(person.id);
              const isSelected = activePeer?.id === person.id;
              const unreadCount = unreadCounts[person.id] || 0;
              return (
                <button
                  key={person.id}
                  onClick={() => setActivePeer(person)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-left transition cursor-pointer ${
                    isSelected
                      ? isLight
                        ? 'bg-zinc-200 text-zinc-900'
                        : 'bg-zinc-800 text-white'
                      : unreadCount > 0
                      ? 'bg-emerald-500/10 border border-emerald-500/20'
                      : isLight
                      ? 'hover:bg-zinc-100 text-zinc-700'
                      : 'hover:bg-zinc-800/50 text-zinc-300'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-sm ${
                          unreadCount > 0 ? 'font-bold text-emerald-400' : 'font-medium'
                        }`}
                      >
                        {person.username}
                      </span>
                    </div>
                    {person.lastMessage && (
                      <p
                        className={`text-xs truncate mt-0.5 ${
                          unreadCount > 0
                            ? isLight
                              ? 'text-zinc-900 font-semibold'
                              : 'text-zinc-200 font-semibold'
                            : 'text-zinc-500'
                        }`}
                      >
                        {person.lastMessage}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {unreadCount > 0 && (
                      <span className="min-w-5 h-5 px-1.5 rounded-full bg-emerald-500 text-zinc-950 text-[11px] font-bold flex items-center justify-center">
                        {unreadCount}
                      </span>
                    )}
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isOnline ? 'bg-emerald-400' : 'bg-zinc-500'
                      }`}
                    />
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      <main className={`flex-1 min-w-0 min-h-0 flex flex-col ${activePeer ? 'flex' : 'hidden md:flex'}`}>
        {activePeer ? (
          <ChatBox
            currentUser={currentUser}
            activePeer={activePeer}
            isPeerOnline={isUserOnline(activePeer.id)}
            socket={socket}
            apiUrl={API_URL}
            onStartCall={handleStartCall}
            onOpenMusicRoom={handleOpenMusicRoom}
            onBackToInbox={() => setActivePeer(null)}
            activeTheme={activeTheme}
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
          onPreviewTheme={(t) => setPreviewTheme(t)}
          apiUrl={API_URL}
        />
      )}

      <CallOverlay
        callState={callState}
        remoteUser={callRemoteUser}
        isVideo={isVideoCall}
        localStream={localStream}
        remoteStream={remoteStream}
        peerConnection={peerConnection}
        onAccept={handleAcceptCall}
        onReject={handleRejectCall}
        onEnd={handleEndCall}
      />

      {incomingMusicInvite && (
        <div className="fixed top-5 right-5 z-50 w-80 bg-zinc-900/95 backdrop-blur-md border border-emerald-500/40 rounded-2xl p-4 shadow-2xl animate-slide-in-right">
          <p className="text-sm font-semibold text-zinc-100">
            {incomingMusicInvite.host.username}
          </p>
          <p className="text-xs text-emerald-400 mt-0.5 mb-3">
            Invited you to a Synchronized Music Room
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => setIncomingMusicInvite(null)}
              className="py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-semibold cursor-pointer"
            >
              Ignore
            </button>
            <button
              onClick={handleAcceptMusicInvite}
              className="py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold cursor-pointer"
            >
              Join Lounge
            </button>
          </div>
        </div>
      )}

      {musicRoomId && (
        <MusicRoomModal
          roomId={musicRoomId}
          currentUser={currentUser}
          peerUser={musicPeer}
          socket={socket}
          onLeave={() => {
            setMusicRoomId(null);
            setMusicPeer(null);
          }}
        />
      )}
    </div>
  );
}