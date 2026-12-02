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
import { getErrorMessage, logClientError } from '../lib/api';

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
  const retryJoinRef = useRef(null);

  const [queue, setQueue] = useState([
    {
      id: 'default-1',
      videoId: 'jfKfPfyJRdk',
      title: 'lofi hip hop radio - beats to relax/study to',
      addedBy: 'Sync Lounge',
    },
  ]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const playerRef = useRef(null);
  const isRemoteActionRef = useRef(false);
  const currentTrack = queue[currentIndex] || null;

  useEffect(() => {
    const joinRoom = () => {
      setJoining(true);
      setJoinError('');
      const fail = (failure) => {
        logClientError('music-join', failure);
        setJoinError(getErrorMessage(failure, 'music'));
        setJoining(false);
      };

      if (!socket.connected) {
        fail(new Error('Realtime connection unavailable'));
        return;
      }

      socket.timeout(12000).emit(
        'music:join',
        { roomId, user: currentUser },
        (timeoutError, response) => {
          if (timeoutError || response?.error) {
            fail(timeoutError || new Error('Music room join rejected'));
            return;
          }
          setJoining(false);
        }
      );
    };
    retryJoinRef.current = joinRoom;

    const initPlayer = () => {
      if (playerRef.current) return;
      playerRef.current = new window.YT.Player('yt-sync-player', {
        height: '100%',
        width: '100%',
        videoId: queue[0].videoId,
        playerVars: {
          autoplay: 0,
          controls: 1,
          rel: 0,
          origin: window.location.origin,
        },
        events: {
          onStateChange: (event) => {
            if (isRemoteActionRef.current) {
              isRemoteActionRef.current = false;
              return;
            }
            const player = event.target;
            const time = player.getCurrentTime ? player.getCurrentTime() : 0;

            if (event.data === window.YT.PlayerState.PLAYING) {
              setIsPlaying(true);
              socket.emit('music:control', {
                roomId,
                action: 'play',
                currentTime: time,
              });
            } else if (event.data === window.YT.PlayerState.PAUSED) {
              setIsPlaying(false);
              socket.emit('music:control', {
                roomId,
                action: 'pause',
                currentTime: time,
              });
            }
          },
        },
      });
    };

    if (window.YT && window.YT.Player) {
      initPlayer();
    } else {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      document.body.appendChild(tag);
      window.onYouTubeIframeAPIReady = initPlayer;
    }

    socket.on('music:queue_added', ({ track }) => {
      setQueue((prev) =>
        prev.some((t) => t.id === track.id) ? prev : [...prev, track]
      );
    });

    socket.on('music:control_sync', ({ action, currentTime, trackIndex }) => {
      const player = playerRef.current;
      isRemoteActionRef.current = true;

      if (action === 'change_track' && typeof trackIndex === 'number') {
        setCurrentIndex(trackIndex);
        return;
      }

      if (!player || !player.seekTo) return;

      if (typeof currentTime === 'number') {
        const drift = Math.abs((player.getCurrentTime() || 0) - currentTime);
        if (drift > 1.5) {
          player.seekTo(currentTime, true);
        }
      }

      if (action === 'play') {
        player.playVideo();
        setIsPlaying(true);
      } else if (action === 'pause') {
        player.pauseVideo();
        setIsPlaying(false);
      }
    });

    socket.on('music:peer_left', () => {
      alert(`${peerUser?.username || 'Your friend'} left the Music Room.`);
      onLeave();
    });

    joinRoom();

    return () => {
      socket.off('music:queue_added');
      socket.off('music:control_sync');
      socket.off('music:peer_left');
      if (playerRef.current?.destroy) {
        playerRef.current.destroy();
        playerRef.current = null;
      }
    };
  }, [roomId]);

  useEffect(() => {
    const player = playerRef.current;
    if (player && player.loadVideoById && currentTrack) {
      isRemoteActionRef.current = true;
      player.loadVideoById(currentTrack.videoId);
      setIsPlaying(true);
    }
  }, [currentIndex]);

  const handleAddTrack = (e) => {
    e.preventDefault();
    setError('');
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

    socket.emit('music:queue_add', { roomId, track: newTrack });
    setUrlInput('');
    setTitleInput('');
  };

  const handleSelectTrack = (idx) => {
    setCurrentIndex(idx);
    socket.emit('music:control', {
      roomId,
      action: 'change_track',
      trackIndex: idx,
    });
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
    if (queue.length === 0) return;
    const nextIdx = (currentIndex + 1) % queue.length;
    handleSelectTrack(nextIdx);
  };

  const handleLeaveRoom = () => {
    socket.emit('music:leave', { roomId });
    onLeave();
  };

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/95 backdrop-blur-md flex flex-col p-6 text-zinc-100 animate-modal-enter">
      <div className="flex items-center justify-between pb-4 border-b border-zinc-800">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/15 text-emerald-400">
            <Music className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-bold text-base">Sync Lounge Music Room</h2>
              <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-emerald-500/15 text-emerald-400 flex items-center gap-1">
                <Radio className="w-3 h-3 animate-pulse" />
                LIVE SYNC
              </span>
            </div>
            <p className="text-xs text-zinc-400">
              Listening with <span className="text-zinc-200 font-medium">{peerUser?.username}</span>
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
                className="p-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition cursor-pointer"
                title={isPlaying ? 'Pause for Everyone' : 'Play for Everyone'}
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>
              <button
                onClick={handleNextTrack}
                aria-label="Next track"
                className="p-3 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 transition cursor-pointer"
                title="Next Track"
              >
                <SkipForward className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 flex flex-col overflow-hidden">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400 mb-3">
            Shared Queue ({queue.length})
          </h3>

          <form onSubmit={handleAddTrack} className="space-y-2 mb-4">
            <input
              type="text"
              placeholder="Paste YouTube URL..."
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-emerald-500"
            />
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Song title (optional)"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                className="flex-1 bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </div>
            {error && <p role="alert" className="text-[11px] text-red-400">{error}</p>}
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
                  onClick={() => handleSelectTrack(idx)}
                  className={`p-3 rounded-xl border text-left transition cursor-pointer flex items-center justify-between ${
                    active
                      ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                      : 'bg-zinc-950 border-zinc-800 hover:border-zinc-700 text-zinc-300'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <p className="text-xs font-medium truncate">{item.title}</p>
                    <p className="text-[11px] text-zinc-500">
                      Added by {item.addedBy}
                    </p>
                  </div>
                  {active && (
                    <span className="text-[10px] font-bold uppercase text-emerald-400 shrink-0">
                      Playing
                    </span>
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