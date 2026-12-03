import { useState, useEffect, useRef } from 'react';
import {
  Music,
  Plus,
  Play,
  Pause,
  SkipForward,
  LogOut,
  Radio,
} from 'lucide-react';
import { getErrorMessage, logClientError, recordClientTelemetry } from '../lib/api';

const DEFAULT_TRACK = {
  id: 'default-1',
  videoId: 'jfKfPfyJRdk',
  title: 'lofi hip hop radio - beats to relax/study to',
  addedBy: 'Sync Lounge',
};

function extractYouTubeId(url) {
  const regex =
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/;
  const match = url.trim().match(regex);
  if (match) return match[1];
  if (/^[a-zA-Z0-9_-]{11}$/.test(url.trim())) return url.trim();
  return null;
}

export default function MusicRoomModal({
  roomId,
  currentUser,
  peerUser,
  socket,
  onLeave,
}) {
  const [urlInput, setUrlInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [error, setError] = useState('');
  const [joinError, setJoinError] = useState('');
  const [joining, setJoining] = useState(false);
  const [joined, setJoined] = useState(false);
  const retryJoinRef = useRef(null);

  const [queue, setQueue] = useState([DEFAULT_TRACK]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hostUserId, setHostUserId] = useState(null);

  const playerRef = useRef(null);
  const dialogRef = useRef(null);
  const playerReadyRef = useRef(false);
  const remoteActionUntilRef = useRef(0);
  const playerTrackIdRef = useRef(null);
  const pendingPlaybackRef = useRef(null);
  const currentTrack = queue[currentIndex] || null;
  const isHost = String(currentUser.id).toLowerCase() === String(hostUserId || '').toLowerCase();
  const livePropsRef = useRef({ currentUser, peerUser, socket, onLeave });

  useEffect(() => {
    livePropsRef.current = { currentUser, peerUser, socket, onLeave };
  }, [currentUser, peerUser, socket, onLeave]);

  useEffect(() => {
    let disposed = false;
    const previousFocus = document.activeElement;
    const dialog = dialogRef.current;
    const getFocusableElements = () => Array.from(
      dialog?.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])'
      ) || []
    );
    getFocusableElements()[0]?.focus();
    const handleDialogKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        livePropsRef.current.socket.emit('music:leave', { roomId });
        livePropsRef.current.onLeave();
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
    const activeSocket = livePropsRef.current.socket;
    const applyRoomStateToPlayer = (state) => {
      const player = playerRef.current;
      const track = state.queue?.[state.currentIndex];
      if (!playerReadyRef.current || !player) {
        pendingPlaybackRef.current = state;
        return;
      }

      pendingPlaybackRef.current = null;
      if (!track) {
        remoteActionUntilRef.current = Date.now() + 2500;
        player.pauseVideo();
        playerTrackIdRef.current = null;
        setIsPlaying(false);
        return;
      }

      remoteActionUntilRef.current = Date.now() + 2500;
      const targetTime = Math.max(0, Number(state.currentTime) || 0);
      const trackChanged = playerTrackIdRef.current !== track.id;
      if (trackChanged) {
        playerTrackIdRef.current = track.id;
        const video = { videoId: track.videoId, startSeconds: targetTime };
        if (state.isPlaying) player.loadVideoById(video);
        else player.cueVideoById(video);
      } else {
        const playerState = player.getPlayerState?.();
        const currentTime = player.getCurrentTime?.() || 0;
        if (Math.abs(currentTime - targetTime) > 2) {
          player.seekTo(targetTime, true);
        }
        if (state.isPlaying && playerState !== window.YT.PlayerState.PLAYING) {
          player.playVideo();
        } else if (!state.isPlaying && playerState === window.YT.PlayerState.PLAYING) {
          player.pauseVideo();
        }
      }
      setIsPlaying(Boolean(state.isPlaying));
    };

    const joinRoom = () => {
      if (disposed) return;
      setJoining(true);
      setJoined(false);
      setJoinError('');
      const fail = (failure) => {
        if (disposed) return;
        logClientError('music-join', failure);
        recordClientTelemetry('room.sync_error', {
          context: 'music',
          error: failure,
          outcome: 'failure',
        });
        setJoinError(getErrorMessage(failure, 'music'));
        setJoined(false);
        setJoining(false);
      };

      if (!activeSocket.connected) {
        fail(new Error('Realtime connection unavailable'));
        return;
      }

      activeSocket.timeout(12000).emit(
        'music:join',
        { roomId, user: livePropsRef.current.currentUser },
        (timeoutError, response) => {
          if (disposed) return;
          if (timeoutError || response?.error) {
            fail(timeoutError || new Error('Music room join rejected'));
            return;
          }
          setJoined(true);
          setJoining(false);
        }
      );
    };
    retryJoinRef.current = joinRoom;

    const initPlayer = () => {
      if (disposed || playerRef.current) return;
      playerRef.current = new window.YT.Player('yt-sync-player', {
        height: '100%',
        width: '100%',
        videoId: DEFAULT_TRACK.videoId,
        playerVars: {
          autoplay: 0,
          controls: 1,
          rel: 0,
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            playerReadyRef.current = true;
            if (pendingPlaybackRef.current) {
              applyRoomStateToPlayer(pendingPlaybackRef.current);
            }
          },
          onStateChange: (event) => {
            if (Date.now() < remoteActionUntilRef.current) return;
            const player = event.target;
            const time = player.getCurrentTime ? player.getCurrentTime() : 0;

            if (event.data === window.YT.PlayerState.PLAYING) {
              setIsPlaying(true);
              activeSocket.emit('music:control', {
                roomId,
                action: 'play',
                currentTime: time,
              });
            } else if (event.data === window.YT.PlayerState.PAUSED) {
              setIsPlaying(false);
              activeSocket.emit('music:control', {
                roomId,
                action: 'pause',
                currentTime: time,
              });
            }
          },
        },
      });
    };

    const handleRoomState = (state) => {
      if (!Array.isArray(state?.queue) || state.queue.length > 100) return;
      const safeIndex = Math.max(
        0,
        Math.min(Number.isInteger(state.currentIndex) ? state.currentIndex : 0, state.queue.length - 1)
      );
      setQueue(state.queue);
      setCurrentIndex(safeIndex);
      setHostUserId(
        typeof state.hostUserId === 'string' ? state.hostUserId.toLowerCase() : null
      );
      setIsPlaying(Boolean(state.isPlaying));
      applyRoomStateToPlayer({ ...state, currentIndex: safeIndex });
    };

    const handleQueueAdded = ({ track }) => {
      if (!track?.id) return;
      setQueue((previous) =>
        previous.some((item) => item.id === track.id) ? previous : [...previous, track]
      );
    };

    const handleConnected = () => joinRoom();
    const handleDisconnected = () => setJoined(false);
    const handlePeerLeft = () => {
      activeSocket.emit('music:leave', { roomId });
      alert(`${livePropsRef.current.peerUser?.username || 'Your friend'} left the Music Room.`);
      livePropsRef.current.onLeave();
    };

    if (window.YT && window.YT.Player) {
      initPlayer();
    } else {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.body.appendChild(tag);
      window.onYouTubeIframeAPIReady = initPlayer;
    }

    activeSocket.on('music:state', handleRoomState);
    activeSocket.on('music:queue_added', handleQueueAdded);
    activeSocket.on('music:peer_left', handlePeerLeft);
    activeSocket.on('connect', handleConnected);
    activeSocket.on('disconnect', handleDisconnected);

    joinRoom();

    return () => {
      disposed = true;
      document.removeEventListener('keydown', handleDialogKeyDown);
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
      activeSocket.off('music:state', handleRoomState);
      activeSocket.off('music:queue_added', handleQueueAdded);
      activeSocket.off('music:peer_left', handlePeerLeft);
      activeSocket.off('connect', handleConnected);
      activeSocket.off('disconnect', handleDisconnected);
      if (playerRef.current?.destroy) {
        playerRef.current.destroy();
        playerRef.current = null;
      }
      playerReadyRef.current = false;
      playerTrackIdRef.current = null;
      pendingPlaybackRef.current = null;
    };
  }, [roomId]);

  useEffect(() => {
    if (!joined) return undefined;
    let previousTime = playerRef.current?.getCurrentTime?.() || 0;
    let previousAt = Date.now();
    const timer = setInterval(() => {
      const player = playerRef.current;
      if (!playerReadyRef.current || !player) return;
      const now = Date.now();
      const currentTime = Math.max(0, Number(player.getCurrentTime?.()) || 0);
      const expectedTime = previousTime + (isPlaying ? (now - previousAt) / 1000 : 0);
      if (Math.abs(currentTime - expectedTime) > 2.5) {
        socket.emit('music:control', {
          roomId,
          action: 'seek',
          currentTime,
        });
      }
      previousTime = currentTime;
      previousAt = now;
    }, 1000);
    return () => clearInterval(timer);
  }, [joined, isHost, isPlaying, roomId, socket, currentTrack?.id]);

  const handleAddTrack = (e) => {
    e.preventDefault();
    setError('');
    if (!joined) {
      setError('Join the music room before adding tracks.');
      return;
    }
    const videoId = extractYouTubeId(urlInput);
    if (!videoId) {
      setError('Paste a valid YouTube link or 11-character video ID.');
      return;
    }

    const newTrack = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      videoId,
      title: titleInput.trim() || `YouTube Track (${videoId})`,
      addedBy: currentUser.username,
    };

    if (!socket.connected || !joined) {
      setError(getErrorMessage(new Error('Realtime connection unavailable'), 'music'));
      return;
    }

    socket.timeout(12000).emit(
      'music:queue_add',
      { roomId, track: newTrack },
      (timeoutError, response) => {
        if (timeoutError || response?.error) {
          const failure = timeoutError || new Error(response.error);
          logClientError('music-queue-add', failure);
          recordClientTelemetry('room.sync_error', {
            context: 'music',
            error: failure,
            outcome: 'failure',
          });
          setError(getErrorMessage(failure, 'music'));
          return;
        }
        setUrlInput('');
        setTitleInput('');
        setError('');
      }
    );
  };

  const handleSelectTrack = (idx) => {
    if (!isHost || idx < 0 || idx >= queue.length) return;
    socket.emit('music:control', {
      roomId,
      action: 'change_track',
      trackIndex: idx,
    });
  };

  const handleRemoveTrack = (trackId) => {
    if (!isHost) return;
    socket.emit('music:queue_remove', { roomId, trackId });
  };

  const handlePlayPause = () => {
    const player = playerRef.current;
    if (!player) return;
    const time = player.getCurrentTime ? player.getCurrentTime() : 0;
    if (isPlaying) {
      player.pauseVideo();
      setIsPlaying(false);
      socket.emit('music:control', { roomId, action: 'pause', currentTime: time });
    } else {
      player.playVideo();
      setIsPlaying(true);
      socket.emit('music:control', { roomId, action: 'play', currentTime: time });
    }
  };

  const handleNextTrack = () => {
    if (!isHost || queue.length === 0) return;
    const nextIdx = (currentIndex + 1) % queue.length;
    handleSelectTrack(nextIdx);
  };

  const handleLeaveRoom = () => {
    socket.emit('music:leave', { roomId });
    onLeave();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="music-room-title"
      ref={dialogRef}
      tabIndex="-1"
      className="fixed inset-0 z-50 bg-zinc-950/95 backdrop-blur-md flex flex-col p-6 text-zinc-100 animate-modal-enter"
    >
      <div className="flex items-center justify-between pb-4 border-b border-zinc-800">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-400">
            <Music className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 id="music-room-title" className="font-bold text-base">Sync Lounge Music Room</h2>
              <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-emerald-500/15 text-emerald-400 flex items-center gap-1">
                <Radio className="w-3 h-3 animate-pulse" />
                LIVE SYNC
              </span>
            </div>
            <p className="text-xs text-zinc-400">
              Listening with <span className="text-zinc-200 font-medium">{peerUser?.username}</span>
              <span className="ml-2 text-emerald-400">{isHost ? 'Host' : 'Listener'}</span>
            </p>
            <p role="status" aria-live="polite" className="sr-only">
              {joining ? 'Joining music room...' : joined ? 'Connected to music room.' : ''}
            </p>
          </div>
        </div>

        <button
          onClick={handleLeaveRoom}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-400 text-xs font-semibold transition cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          Leave Room
        </button>
      </div>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-3 gap-6 pt-6 overflow-hidden">
        <div className="lg:col-span-2 flex flex-col bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden">
          <div className="flex-1 bg-black relative min-h-[260px]">
            <div id="yt-sync-player" className="w-full h-full" />
          </div>

          <div className="p-4 bg-zinc-900 border-t border-zinc-800 flex items-center justify-between">
            <div className="min-w-0 pr-4">
              <p className="text-sm font-semibold truncate">
                {currentTrack?.title || 'No track selected'}
              </p>
              <p className="text-xs text-zinc-400">
                Added by {currentTrack?.addedBy || 'Host'}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={handlePlayPause}
                aria-label={isPlaying ? 'Pause music for everyone' : 'Play music for everyone'}
                disabled={!joined}
                className="p-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition cursor-pointer"
                title={isPlaying ? 'Pause for Everyone' : 'Play for Everyone'}
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>
              <button
                onClick={handleNextTrack}
                aria-label="Next track"
                disabled={!joined || !isHost || queue.length === 0}
                className="p-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 transition cursor-pointer"
                title={isHost ? 'Next Track' : 'Only the host can skip tracks'}
              >
                <SkipForward className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 flex flex-col overflow-hidden">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Shared Queue ({queue.length})
            </h3>
            <span className="text-[10px] text-zinc-500">
              {isHost ? 'Host controls enabled' : 'Host controls only'}
            </span>
          </div>

          <form onSubmit={handleAddTrack} className="space-y-2 mb-4">
            <input
              type="text"
              placeholder="Paste YouTube URL..."
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              aria-label="YouTube URL or video ID"
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'music-room-error' : undefined}
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-emerald-500"
            />
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Song title (optional)"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                aria-label="Song title (optional)"
                aria-describedby={error ? 'music-room-error' : undefined}
                className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={!joined}
                aria-busy={joining}
                title={!joined ? 'Join the room before adding tracks' : 'Add track to shared queue'}
                className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            {error && (
              <p id="music-room-error" role="alert" className="text-[11px] text-red-400">
                {error}
              </p>
            )}
            {joinError && (
              <div role="alert" className="text-[11px] text-red-400">
                <p>{joinError}</p>
                <button
                  type="button"
                  disabled={joining}
                  aria-busy={joining}
                  onClick={() => retryJoinRef.current?.()}
                  className="mt-1 font-semibold underline underline-offset-2"
                >
                  {joining ? 'Joining...' : 'Retry'}
                </button>
              </div>
            )}
          </form>

          <div className="flex-1 overflow-y-auto space-y-2 pr-1">
            {queue.map((item, idx) => {
              const active = idx === currentIndex;
              return (
                <div
                  key={item.id}
                  className={`p-3 rounded-xl border transition flex items-center gap-2 ${
                    active
                      ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectTrack(idx)}
                    disabled={!joined || !isHost}
                    aria-label={`Play ${item.title}`}
                    className="min-w-0 flex-1 text-left disabled:cursor-default"
                    title={isHost ? 'Play this track' : 'Only the host can skip tracks'}
                  >
                    <p className="text-xs font-medium truncate">{item.title}</p>
                    <p className="text-[11px] text-zinc-500">
                      Added by {item.addedBy}
                      {active ? ' · Playing' : ''}
                    </p>
                  </button>
                  {joined && isHost && item.id !== DEFAULT_TRACK.id && (
                    <button
                      type="button"
                      onClick={() => handleRemoveTrack(item.id)}
                      aria-label={`Remove ${item.title} from queue`}
                      title="Remove from queue"
                      className="shrink-0 rounded-lg px-2 py-1 text-xs text-zinc-400 hover:bg-red-500/10 hover:text-red-400"
                    >
                      Remove
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}