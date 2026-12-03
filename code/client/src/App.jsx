import { useState, useEffect, useRef, useCallback, useReducer } from 'react';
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
  LoaderCircle,
} from 'lucide-react';
import ErrorBoundary from './components/ErrorBoundary';
import ChatBox from './components/ChatBox';
import ProfileModal from './components/ProfileModal';
import CallOverlay from './components/CallOverlay';
import MusicRoomModal from './components/MusicRoomModal';
import {
  getErrorMessage,
  logClientError,
  recordClientTelemetry,
  requestJson,
} from './lib/api';
import {
  callLifecycleReducer,
  musicInvitationReducer,
  searchStateReducer,
} from './lib/stateMachines';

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
    const { iceServers } = await requestJson(
      `${API_URL}/api/turn-credentials`,
      {},
      { context: 'turn', timeoutMs: 4000, silent: true }
    );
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
    logClientError('turn-credentials', error);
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
      logClientError('ice-restart', error);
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
  const [authStatus, setAuthStatus] = useState('');
  const [authRetry, setAuthRetry] = useState(null);
  const [appError, setAppError] = useState(null);

  const [onlineUserIds, setOnlineUserIds] = useState([]);
  const [searchHandle, setSearchHandle] = useState('');
  const [searchState, setSearchState] = useReducer(searchStateReducer, {
    status: 'idle',
    query: '',
    error: '',
    user: null,
    canRetry: false,
    retryOnSuccess: false,
  });
  const [contacts, setContacts] = useState([]);
  const [quickStartDismissedFor, setQuickStartDismissedFor] = useState(null);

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
  const musicRetryRef = useRef(null);
  const searchDebounceRef = useRef(null);
  const searchControllerRef = useRef(null);
  const activeMediaCallRef = useRef(null);
  const localStreamRef = useRef(null);
  const callRef = useRef(null);
  const exitTimerRef = useRef(null);
  const searchSequenceRef = useRef(0);

  const userId = currentUser?.id;
  const showQuickStart = Boolean(
    userId &&
    quickStartDismissedFor !== userId &&
    localStorage.getItem(`synclounge_onboarding_dismissed_${userId}`) !== 'true'
  );
  const [callState, setCallState] = useReducer(callLifecycleReducer, 'idle');
  const [callFeedback, setCallFeedback] = useState('');
  const [callRemoteUser, setCallRemoteUser] = useState(null);
  const [isVideoCall, setIsVideoCall] = useState(false);
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [peerConnection, setPeerConnection] = useState(null);

  // Phase 4: Music Room States
  const [musicRoomId, setMusicRoomId] = useState(null);
  const [musicPeer, setMusicPeer] = useState(null);
  const [incomingMusicInvite, setIncomingMusicInvite] = useReducer(
    musicInvitationReducer,
    null
  );
  const musicInviteDialogRef = useRef(null);

  useEffect(() => {
    if (!incomingMusicInvite) return undefined;
    const dialog = musicInviteDialogRef.current;
    const previousFocus = document.activeElement;
    const getFocusableElements = () => Array.from(
      dialog?.querySelectorAll('button:not([disabled])') || []
    );
    getFocusableElements()[0]?.focus();

    const handleDialogKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        socket.emit('music:decline', {
          invitationId: incomingMusicInvite.invitationId,
          roomId: incomingMusicInvite.roomId,
        });
        setIncomingMusicInvite({ type: 'clear' });
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusableElements();
      if (focusable.length === 0) {
        event.preventDefault();
        dialog?.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleDialogKeyDown);
    return () => {
      document.removeEventListener('keydown', handleDialogKeyDown);
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, [incomingMusicInvite]);

  useEffect(() => {
    requestJson(
      `${API_URL}/health`,
      {},
      { context: 'health', timeoutMs: 4000, silent: true }
    ).catch(() => {});
  }, []);

  const reportAppError = (context, error, retry) => {
    if (!error?.status && !['NETWORK', 'TIMEOUT'].includes(error?.code)) {
      logClientError(context, error);
    }
    if (context === 'music') {
      recordClientTelemetry('room.sync_error', {
        context: 'music',
        error,
        outcome: 'failure',
      });
    }
    setAppError({
      context,
      message: getErrorMessage(error, context),
      retry,
    });
  };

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

  const cleanupCall = (terminalState = 'idle', feedback = '') => {
    const call = callRef.current;
    callRef.current = null;
    if (call && terminalState !== 'idle') {
      if (call.connectedAt) {
        recordClientTelemetry('call.duration', {
          context: 'call',
          durationMs: Date.now() - call.connectedAt,
          outcome: 'success',
        });
      } else {
        recordClientTelemetry('call.setup_failed', {
          context: 'call',
          durationMs: Date.now() - call.startedAt,
          outcome: 'failure',
          reason: terminalState,
        });
      }
    }
    clearTimeout(exitTimerRef.current);
    clearTimeout(call?.retryTimer);
    clearTimeout(call?.failureTimer);
    closeMediaCall();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    setLocalStream(null);

    setCallState(terminalState);
    setCallFeedback(feedback);
    if (terminalState !== 'idle') {
      exitTimerRef.current = setTimeout(() => {
        setCallState('idle');
        setCallFeedback('');
        setCallRemoteUser(null);
      }, 2500);
    } else {
      setCallRemoteUser(null);
      setCallFeedback('');
    }
  };

  const finishCallLocally = (state, feedback) => cleanupCall(state, feedback);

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
      clearTimeout(call.failureTimer);
      setRemoteStream(stream);
      if (!call.connectedAt) {
        call.connectedAt = Date.now();
        socket.emit('call:connected', { callId: call.id });
      }
      setCallState('connected');
    });
    mediaCall.on('close', () => {
      removeIceMonitor();
      if (activeMediaCallRef.current !== mediaCall) return;
      call.hasRemoteTracks = false;
      setRemoteStream(null);
    });
    mediaCall.on('error', (error) => {
      if (callRef.current !== call || call.attempt < 2) return;
      logClientError('call-media', error);
      socket.emit('call:failed', { callId: call.id });
      finishCallLocally('failed', 'Call media could not connect.');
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
      if (callRef.current === call) {
        if (attempt >= 2) {
          socket.emit('call:failed', { callId: call.id });
          finishCallLocally('failed', getErrorMessage(error, 'call'));
        } else {
          logClientError('call-media', error);
        }
      }
    }
  };

  useEffect(() => {
    if (!currentUser) return;

    const controller = new AbortController();
    const loadConversations = () =>
      requestJson(
        `${API_URL}/api/conversations/${currentUser.id}`,
        { signal: controller.signal },
        { context: 'api' }
      ).then((data) => {
        if (Array.isArray(data)) {
          setContacts(data);
        }
      });

    loadConversations().catch((error) => {
      if (!controller.signal.aborted) {
        reportAppError('api', error, () => {
          loadConversations().catch((retryError) =>
            reportAppError('api', retryError, null)
          );
        });
      }
    });
    return () => controller.abort();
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
      setAppError((current) => current?.context === 'realtime' ? null : current);
      registerPeer();
      socket.emit('get-online-users');
    };
    const handleDisconnect = (reason) => {
      recordClientTelemetry('socket.disconnect', {
        context: 'realtime',
        outcome: 'failure',
        reason,
      });
      if (callRef.current) finishCallLocally('failed', 'Call service disconnected.');
      setIncomingMusicInvite({ type: 'clear' });
      reportAppError(
        'realtime',
        new Error(reason || 'Realtime connection interrupted'),
        () => socket.connect()
      );
    };
    const handleConnectError = (error) => {
      reportAppError('realtime', error, () => socket.connect());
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
      peer.on('error', (error) => logClientError('peer-signaling', error));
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
    socket.on('connect_error', handleConnectError);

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

      setContacts((prev) => {
        const recentPeer = prev.find((contact) => String(contact.id) === String(peerId));
        if (!recentPeer) return prev;
        return [
          { ...recentPeer, lastMessage: msg.content },
          ...prev.filter((contact) => String(contact.id) !== String(peerId)),
        ];
      });

      if (
        isIncoming &&
        String(activePeerRef.current?.id) !== String(msg.sender_id)
      ) {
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
      callRef.current = {
        id: callId,
        phase: 'incoming',
        remotePeerId: peerId,
        startedAt: Date.now(),
      };
      setCallRemoteUser(caller);
      setIsVideoCall(isVideo);
      setCallState('incoming');
      setCallFeedback('');
    });

    socket.on('call:accepted', ({ callId, peerId }) => {
      const call = callRef.current;
      if (call?.id !== callId || !['ringing', 'accepting'].includes(call.phase)) return;
      const isCaller = call.phase === 'ringing';

      call.phase = 'connecting';
      call.remotePeerId = peerId;
      setCallState('connecting');

      if (isCaller) {
        beginMediaAttempt(call, 1);
        call.retryTimer = setTimeout(() => {
          if (hasConnectedMedia(call)) return;
          beginMediaAttempt(call, 2);
          call.failureTimer = setTimeout(() => {
            if (callRef.current !== call || hasConnectedMedia(call)) return;
            socket.emit('call:failed', { callId: call.id });
            finishCallLocally('failed', 'Call media could not connect.');
          }, MEDIA_RETRY_MS);
        }, MEDIA_RETRY_MS);
      }
    });

    socket.on('call:rejected', ({ callId }) => {
      if (callRef.current?.id !== callId) return;
      finishCallLocally('declined', 'Call declined');
    });

    socket.on('call:ended', ({ callId }) => {
      if (callRef.current?.id === callId) finishCallLocally('cancelled', 'Call ended');
    });

    socket.on('call:unavailable', ({ callId, reason }) => {
      if (callRef.current?.id !== callId) return;
      finishCallLocally(
        'failed',
        reason === 'User offline/unavailable' ? reason : 'User offline/unavailable'
      );
    });

    socket.on('call:timed-out', ({ callId }) => {
      if (callRef.current?.id === callId) {
        finishCallLocally('timed-out', 'No answer (timed out)');
      }
    });

    socket.on('call:cancelled', ({ callId }) => {
      if (callRef.current?.id === callId) {
        finishCallLocally('cancelled', 'Call cancelled');
      }
    });

    socket.on('call:failed', ({ callId }) => {
      if (callRef.current?.id === callId) {
        finishCallLocally('failed', 'Call failed');
      }
    });

    socket.on('music:invited', ({ invitationId, host, roomId }) => {
      setIncomingMusicInvite({
        type: 'receive',
        invitation: { invitationId, host, roomId },
      });
    });
    socket.on('music:invite_expired', ({ invitationId }) => {
      setIncomingMusicInvite({ type: 'dismiss', invitationId });
    });
    socket.on('music:invite_cancelled', ({ invitationId }) => {
      setIncomingMusicInvite({ type: 'dismiss', invitationId });
    });
    const handleMusicUnavailable = ({ reason }) => {
      reportAppError(
        'music',
        new Error(reason || 'Music room unavailable'),
        () => musicRetryRef.current?.()
      );
    };
    socket.on('music:unavailable', handleMusicUnavailable);

    const peerInitialization = initializePeer();
    peerInitializationRef.current = peerInitialization;
    peerInitialization.catch((error) => {
      if (!cancelled) {
        logClientError('peer-initialization', error);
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
      socket.off('connect_error', handleConnectError);
      socket.off('disconnect', handleDisconnect);
      socket.off('dm:incoming_contact');
      socket.off('dm:receive');
      socket.off('call:incoming');
      socket.off('call:accepted');
      socket.off('call:rejected');
      socket.off('call:ended');
      socket.off('call:unavailable');
      socket.off('call:timed-out');
      socket.off('call:cancelled');
      socket.off('call:failed');
      socket.off('music:invited');
      socket.off('music:invite_expired');
      socket.off('music:invite_cancelled');
      socket.off('music:unavailable', handleMusicUnavailable);
      cleanupCall();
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
    const call = {
      id: crypto.randomUUID(),
      phase: 'requesting-permission',
      isVideo: withVideo,
      startedAt: Date.now(),
    };
    callRef.current = call;
    setCallRemoteUser(activePeer);
    setIsVideoCall(withVideo);
    setCallState('requesting-permission');
    setCallFeedback('');

    try {
      if (!await prepareCallMedia(call, withVideo)) return;
      call.phase = 'ringing';
      setCallState('ringing');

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
      finishCallLocally('failed', getErrorMessage(error, 'call'));
    }
  };

  const handleAcceptCall = async () => {
    const call = callRef.current;
    if (call?.phase !== 'incoming') return;
    call.phase = 'requesting-permission';
    setCallState('requesting-permission');

    try {
      if (!await prepareCallMedia(call, isVideoCall)) return;
      // The PeerJS offer can arrive before the Socket.IO acceptance echo.
      call.readyToAnswer = true;
      call.phase = 'accepting';
      setCallState('connecting');
      socket.emit('call:accepted', {
        callId: call.id,
        to: callRemoteUser.id,
        peerId: peerInstanceRef.current.id,
      });
    } catch (error) {
      if (callRef.current !== call) return;
      socket.emit('call:failed', { callId: call.id });
      finishCallLocally('failed', getErrorMessage(error, 'call'));
    }
  };

  const handleRejectCall = () => {
    const call = callRef.current;
    if (!call) return;
    const incoming = ['incoming', 'requesting-permission'].includes(call.phase) && !call.readyToAnswer;
    socket.emit(incoming ? 'call:reject' : 'call:end', { callId: call.id });
    finishCallLocally(incoming ? 'declined' : 'cancelled', incoming ? 'Call declined' : 'Call cancelled');
  };

  const handleEndCall = () => {
    const call = callRef.current;
    if (!call) return;
    socket.emit('call:end', { callId: call.id });
    finishCallLocally('cancelled', 'Call ended');
  };

  const handleOpenMusicRoom = () => {
    musicRetryRef.current = () => handleOpenMusicRoom();
    if (!activePeer) return;
    if (!socket.connected) {
      reportAppError(
        'music',
        new Error('Realtime connection unavailable'),
        () => handleOpenMusicRoom()
      );
      return;
    }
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
    const invite = incomingMusicInvite;
    socket.timeout(12000).emit(
      'music:accept',
      { invitationId: invite.invitationId, roomId: invite.roomId },
      (timeoutError, response) => {
        if (timeoutError || response?.error) {
          reportAppError(
            'music',
            timeoutError || new Error(response.error),
            () => setIncomingMusicInvite({ type: 'receive', invitation: invite })
          );
          return;
        }
        setMusicPeer(invite.host);
        setMusicRoomId(response.roomId);
        setIncomingMusicInvite({ type: 'clear' });
      }
    );
  };

  const handleDeclineMusicInvite = () => {
    if (!incomingMusicInvite) return;
    socket.emit('music:decline', {
      invitationId: incomingMusicInvite.invitationId,
      roomId: incomingMusicInvite.roomId,
    });
    setIncomingMusicInvite({ type: 'clear' });
  };

  const runAuthAction = async (action, context) => {
    setAuthError('');
    setAuthRetry(null);
    setLoading(true);
    setAuthStatus('Connecting...');

    try {
      const data = await action();
      localStorage.setItem('sync_lounge_user', JSON.stringify(data));
      setCurrentUser(data);
      setUsernameInput('');
      setPasswordInput('');
    } catch (error) {
      setAuthError(getErrorMessage(error, context));
      setAuthRetry(() => () => runAuthAction(action, context));
    } finally {
      setLoading(false);
      setAuthStatus('');
    }
  };

  const submitAuth = (mode = authMode) => {
    const credentials = { username: usernameInput, password: passwordInput };
    const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
    const action = () =>
      requestJson(
        `${API_URL}${endpoint}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(credentials),
        },
        {
          context: 'auth',
          timeoutMs: 12000,
          onSlow: () => setAuthStatus('Waking server (Render cold start)...'),
        }
      );
    return runAuthAction(action, 'auth');
  };

  const handleAuthSubmit = (event) => {
    event.preventDefault();
    return submitAuth(authMode);
  };

  const handleGuestLogin = () => {
    const action = () =>
      requestJson(
        `${API_URL}/api/auth/guest`,
        { method: 'POST' },
        {
          context: 'guest',
          timeoutMs: 12000,
          onSlow: () => setAuthStatus('Waking server (Render cold start)...'),
        }
      );
    return runAuthAction(action, 'guest');
  };

  const cancelPendingSearch = useCallback(() => {
    clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = null;
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    searchSequenceRef.current += 1;
  }, []);

  const openUserChat = useCallback((user) => {
    cancelPendingSearch();
    setContacts((previous) =>
      previous.some((contact) => contact.id === user.id)
        ? previous
        : [user, ...previous]
    );
    setActivePeer(user);
    setSearchHandle('');
    setSearchState({
      status: 'idle',
      query: '',
      error: '',
      user: null,
      canRetry: false,
      retryOnSuccess: false,
    });
  }, [cancelPendingSearch]);

  const performUserSearch = useCallback(async (queryValue, { openOnSuccess = false } = {}) => {
    const query = queryValue.trim();
    if (!query) return;
    clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = null;
    searchControllerRef.current?.abort();
    const controller = new AbortController();
    searchControllerRef.current = controller;
    const requestSequence = ++searchSequenceRef.current;
    setSearchState({
      status: 'searching',
      query,
      error: '',
      user: null,
      canRetry: false,
      retryOnSuccess: false,
    });

    try {
      const result = await requestJson(
        `${API_URL}/api/users/search?handle=${encodeURIComponent(query)}`,
        { signal: controller.signal },
        { context: 'search', timeoutMs: 10000 }
      );
      if (controller.signal.aborted || requestSequence !== searchSequenceRef.current) return;
      const user = result?.user === null ? null : result?.user || result;
      if (!user) {
        setSearchState({
          status: 'empty',
          query,
          error: '',
          user: null,
          canRetry: false,
          retryOnSuccess: false,
        });
        return;
      }
      if (typeof user.id !== 'string') {
        throw new Error('Search response did not contain a valid user.');
      }
      if (user.id === userId) {
        setSearchState({
          status: 'error',
          query,
          error: "That's your own account!",
          user: null,
          canRetry: false,
          retryOnSuccess: false,
        });
        return;
      }

      if (openOnSuccess) {
        openUserChat(user);
      } else {
        setSearchState({
          status: 'results',
          query,
          error: '',
          user,
          canRetry: false,
          retryOnSuccess: false,
        });
      }
    } catch (error) {
      if (
        controller.signal.aborted ||
        error?.name === 'AbortError' ||
        requestSequence !== searchSequenceRef.current
      ) return;
      setSearchState({
        status: 'error',
        query,
        error: getErrorMessage(error, 'search'),
        user: null,
        canRetry: true,
        retryOnSuccess: openOnSuccess,
      });
    } finally {
      if (searchControllerRef.current === controller) searchControllerRef.current = null;
    }
  }, [userId, openUserChat]);

  useEffect(() => {
    const query = searchHandle.trim();
    if (query.length < 3) {
      return undefined;
    }

    const timer = setTimeout(
      () => performUserSearch(query),
      300
    );
    searchDebounceRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (searchDebounceRef.current === timer) {
        searchDebounceRef.current = null;
      }
    };
  }, [searchHandle, performUserSearch]);

  useEffect(() => () => cancelPendingSearch(), [cancelPendingSearch]);

  const handleSearchUser = (event) => {
    event.preventDefault();
    const query = searchHandle.trim();
    if (!query) return;
    if (query.length < 3) {
      cancelPendingSearch();
      setSearchState({
        status: 'error',
        query,
        error: 'Enter at least 3 characters to search.',
        user: null,
        canRetry: false,
        retryOnSuccess: false,
      });
      return;
    }
    if (searchState.status === 'results' && searchState.query === query) {
      openUserChat(searchState.user);
      return;
    }
    performUserSearch(query, { openOnSuccess: true });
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
    if (callRef.current) socket.emit('call:end', { callId: callRef.current.id });
    cleanupCall();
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
                setAuthRetry(null);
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
                setAuthRetry(null);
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
            <div
              id="auth-error"
              role="alert"
              className="mb-4 px-3.5 py-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs"
            >
              <p>{authError}</p>
              {authRetry && (
                <button
                  type="button"
                  onClick={authRetry}
                  className="mt-2 underline underline-offset-2 font-semibold"
                >
                  Retry
                </button>
              )}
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
                  aria-invalid={Boolean(authError)}
                  aria-describedby={authError ? 'auth-error' : 'auth-username-help'}
                  required
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-10 pr-4 py-3 text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>
              <p id="auth-username-help" className="sr-only">
                Enter a username to sign in or create an account.
              </p>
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
                  aria-invalid={Boolean(authError)}
                  aria-describedby={authError ? 'auth-error' : 'auth-password-help'}
                  required
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-10 pr-4 py-3 text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>
              <p id="auth-password-help" className="sr-only">
                Enter your password to continue.
              </p>
            </div>

            <button
              type="submit"
              disabled={loading || !usernameInput.trim() || !passwordInput}
              aria-busy={loading}
              aria-describedby="auth-action-help"
              className="w-full bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-zinc-950 font-semibold py-3 rounded-xl transition cursor-pointer"
            >
              {loading
                ? authStatus
                : authMode === 'login'
                ? 'Log In to Account'
                : 'Create Unique ID'}
            </button>
            <p id="auth-action-help" className="min-h-4 text-xs text-zinc-500" aria-live="polite">
              {loading
                ? authStatus
                : !usernameInput.trim() || !passwordInput
                ? 'Enter a username and password to continue.'
                : ''}
            </p>
          </form>

          <div className="relative flex py-4 items-center">
            <div className="grow border-t border-zinc-800"></div>
            <span className="shrink mx-3 text-xs text-zinc-500">OR</span>
            <div className="grow border-t border-zinc-800"></div>
          </div>

          <button
            type="button"
            disabled={loading}
            aria-busy={loading}
            aria-describedby="guest-action-help"
            onClick={handleGuestLogin}
            className="w-full bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium py-3 rounded-xl transition cursor-pointer text-sm"
          >
            {loading ? authStatus : 'Continue as Instant Guest'}
          </button>
          <p id="guest-action-help" className="mt-2 min-h-4 text-xs text-zinc-500" aria-live="polite">
            {loading ? 'Please wait for the current request to finish.' : ''}
          </p>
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
      <a
        className="app-skip-link"
        href={activePeer ? '#main-content' : '#conversation-list'}
      >
        Skip to {activePeer ? 'conversation' : 'recent conversations'}
      </a>
      {appError && (
        <div
          role="alert"
          className="fixed top-3 left-1/2 z-[70] flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-red-500/30 bg-zinc-900 px-4 py-3 text-sm text-red-300 shadow-xl"
        >
          <span>{appError.message}</span>
          {appError.retry && (
            <button
              type="button"
              onClick={appError.retry}
              className="shrink-0 font-semibold underline underline-offset-2"
            >
              Retry
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss error"
            title="Dismiss error"
            onClick={() => setAppError(null)}
            className="shrink-0 rounded px-1 text-zinc-300 hover:text-white"
          >
            ×
          </button>
        </div>
      )}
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
                aria-label={copiedId ? 'Username copied' : 'Copy username'}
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
              aria-label="Settings"
              className={`p-2 text-zinc-400 hover:text-emerald-500 rounded-lg transition cursor-pointer ${
                isLight ? 'hover:bg-zinc-100' : 'hover:bg-zinc-800'
              }`}
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              onClick={handleLogout}
              title="Log Out"
              aria-label="Log out"
              className={`p-2 text-zinc-400 hover:text-red-400 rounded-lg transition cursor-pointer ${
                isLight ? 'hover:bg-zinc-100' : 'hover:bg-zinc-800'
              }`}
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {showQuickStart && (
          <section
            aria-label="Quick start"
            className="mx-3 mt-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs text-zinc-300"
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <p className="font-semibold text-emerald-400">Quick start</p>
              <button
                type="button"
                onClick={() => {
                  localStorage.setItem(`synclounge_onboarding_dismissed_${userId}`, 'true');
                  setQuickStartDismissedFor(userId);
                }}
                className="rounded px-1 text-zinc-400 underline underline-offset-2 hover:text-white"
              >
                Dismiss
              </button>
            </div>
            <ul className="space-y-1">
              <li>Search for a username and open the conversation to message.</li>
              <li>Use the phone or video button to start a call.</li>
              <li>Choose Invite to Room for synchronized music.</li>
            </ul>
          </section>
        )}

        <form
          role="search"
          onSubmit={handleSearchUser}
          className={`p-3 border-b ${isLight ? 'border-zinc-200' : 'border-zinc-800'}`}
        >
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-3" />
            <input
              type="text"
              placeholder="Search username (e.g. sanjay)"
              aria-label="Search users"
              aria-describedby="search-status"
              aria-busy={searchState.status === 'searching'}
              value={searchHandle}
              onChange={(event) => {
                const value = event.target.value;
                const query = value.trim();
                cancelPendingSearch();
                setSearchHandle(value);
                setSearchState({
                  status: 'idle',
                  query,
                  error: '',
                  user: null,
                  canRetry: false,
                  retryOnSuccess: false,
                });
              }}
              className={`w-full border rounded-xl pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-emerald-500 ${
                isLight
                  ? 'bg-zinc-100 border-zinc-200 text-zinc-900'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-100'
              }`}
            />
          </div>
          <div id="search-status" className="mt-2 px-1 text-xs" aria-live="polite">
            {searchHandle.trim().length > 0 && searchHandle.trim().length < 3 && (
              <p className="text-zinc-500">Enter at least 3 characters to search.</p>
            )}
            {searchState.status === 'searching' && (
              <p className="flex items-center gap-2 text-zinc-400">
                <LoaderCircle aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                Searching users...
              </p>
            )}
            {searchState.status === 'empty' && (
              <p role="status" className="text-zinc-400">
                No users found matching &apos;{searchState.query}&apos;
              </p>
            )}
            {searchState.status === 'error' && (
              <div role="alert" className="text-red-400">
                <p>{searchState.error}</p>
                {searchState.canRetry && (
                  <button
                    type="button"
                    onClick={() =>
                      performUserSearch(searchState.query, {
                        openOnSuccess: searchState.retryOnSuccess,
                      })
                    }
                    className="mt-1 font-semibold underline underline-offset-2"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}
            {searchState.status === 'results' && searchState.user && (
              <button
                type="button"
                onClick={() => openUserChat(searchState.user)}
                className="text-emerald-500 hover:underline"
              >
                Open chat with {searchState.user.username}
              </button>
            )}
          </div>
        </form>

        <div
          id="conversation-list"
          tabIndex="-1"
          className="flex-1 overflow-y-auto p-2 space-y-1"
        >
          <div className="flex items-center justify-between px-3 py-2">
            <h2 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              Recent Conversations
            </h2>
            <span className="text-[10px] text-zinc-500">{contacts.length}</span>
          </div>
          {contacts.length === 0 ? (
            <div role="status" className="text-center text-zinc-500 text-xs mt-10 px-4">
              <UserPlus className="w-6 h-6 mx-auto mb-2 opacity-50" />
              No conversations yet. Search for someone to start a chat, call, or music room.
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
                      <span
                        role="status"
                        aria-label={`${unreadCount} unread message${unreadCount === 1 ? '' : 's'}`}
                        className="min-w-5 h-5 px-1.5 rounded-full bg-emerald-500 text-zinc-950 text-[11px] font-bold flex items-center justify-center"
                      >
                        {unreadCount}
                      </span>
                    )}
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isOnline ? 'bg-emerald-400' : 'bg-zinc-500'
                      }`}
                    />
                    <span
                      className={`text-[10px] font-medium ${
                        isOnline ? 'text-emerald-400' : 'text-zinc-500'
                      }`}
                    >
                      {isOnline ? 'Online' : 'Offline'}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      <main
        id="main-content"
        tabIndex="-1"
        className={`flex-1 min-w-0 min-h-0 flex flex-col ${activePeer ? 'flex' : 'hidden md:flex'}`}
      >
        {activePeer ? (
          <ErrorBoundary name="Chat" context="message">
            <ChatBox
              key={activePeer.id}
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
          </ErrorBoundary>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            {searchState.status === 'error' ? (
              <div role="alert" className="px-4 text-center text-red-400 text-sm">
                <p>{searchState.error}</p>
                {searchState.canRetry && (
                  <button
                    type="button"
                    onClick={() =>
                      performUserSearch(searchState.query, {
                        openOnSuccess: searchState.retryOnSuccess,
                      })
                    }
                    className="mt-2 font-semibold underline underline-offset-2"
                  >
                    Retry
                  </button>
                )}
              </div>
            ) : (
              <p className="text-zinc-500 text-sm">
                Select or search a username on the left to open a chat.
              </p>
            )}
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

      <ErrorBoundary
        name="Call controls"
        context="call"
        onError={() => {
          if (callRef.current) finishCallLocally('failed', 'Call controls failed.');
        }}
      >
        <CallOverlay
          callState={callState}
          feedback={callFeedback}
          remoteUser={callRemoteUser}
          isVideo={isVideoCall}
          localStream={localStream}
          remoteStream={remoteStream}
          peerConnection={peerConnection}
          onAccept={handleAcceptCall}
          onReject={handleRejectCall}
          onEnd={handleEndCall}
        />
      </ErrorBoundary>

      {incomingMusicInvite && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="music-invite-title"
          aria-describedby="music-invite-description"
          ref={musicInviteDialogRef}
          tabIndex="-1"
          className="fixed top-5 right-5 z-50 w-80 bg-zinc-900/95 backdrop-blur-md border border-emerald-500/40 rounded-2xl p-4 shadow-2xl animate-slide-in-right"
        >
          <p id="music-invite-title" className="text-sm font-semibold text-zinc-100">
            {incomingMusicInvite.host.username}
          </p>
          <p id="music-invite-description" className="text-xs text-emerald-400 mt-0.5 mb-3">
            Invited you to a Synchronized Music Room
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleDeclineMusicInvite}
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
        <ErrorBoundary
          name="Music room"
          context="music"
          onError={() => {
            socket.emit('music:leave', { roomId: musicRoomId });
          }}
        >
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
        </ErrorBoundary>
      )}
    </div>
  );
}