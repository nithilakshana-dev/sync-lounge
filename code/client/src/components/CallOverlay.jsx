import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Phone,
  PhoneOff,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from 'lucide-react';

export default function CallOverlay({
  callState,
  feedback = '',
  remoteUser,
  isVideo,
  localStream,
  remoteStream,
  peerConnection,
  onAccept,
  onReject,
  onEnd,
}) {
  const [micMuted, setMicMuted] = useState(false);
  const [speakerMuteState, setSpeakerMuteState] = useState({ stream: null, muted: false });
  const [camOff, setCamOff] = useState(!isVideo);
  const [seconds, setSeconds] = useState(0);
  const [iceConnectionState, setIceConnectionState] = useState('new');

  const [needsPlayback, setNeedsPlayback] = useState(false);
  const localVideoRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const dialogRef = useRef(null);
  const callbacksRef = useRef({ onAccept, onReject, onEnd });
  callbacksRef.current = { onAccept, onReject, onEnd };
  const speakerMuted = Boolean(
    remoteStream &&
    speakerMuteState.stream === remoteStream &&
    speakerMuteState.muted
  );

  const playRemoteMedia = useCallback(async (element, stream, muted = false) => {
    try {
      element.muted = muted;
      element.volume = 1.0;
      await element.play();
      if (
        (remoteAudioRef.current === element || remoteVideoRef.current === element) &&
        element.srcObject === stream
      ) {
        setNeedsPlayback(false);
      }
    } catch (error) {
      if (
        (remoteAudioRef.current !== element && remoteVideoRef.current !== element) ||
        element.srcObject !== stream ||
        error?.name === 'AbortError'
      ) return;
      setNeedsPlayback(true);
    }
  }, []);

  useEffect(() => {
    setCamOff(!isVideo);
    setMicMuted(false);
  }, [isVideo, localStream]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const previousFocus = document.activeElement;
    const getFocusableElements = () => Array.from(
      dialog.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])')
    );
    getFocusableElements()[0]?.focus();

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (callState === 'incoming') callbacksRef.current.onReject?.();
        else if (!['declined', 'cancelled', 'timed-out', 'failed'].includes(callState)) {
          callbacksRef.current.onEnd?.();
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = getFocusableElements();
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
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

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, [callState]);

  const showLocalVideo = isVideo && localStream && !camOff &&
    callState !== 'incoming' &&
    !['declined', 'cancelled', 'timed-out', 'failed', 'idle'].includes(callState);
  useEffect(() => {
    const element = localVideoRef.current;
    if (showLocalVideo && element && element.srcObject !== localStream) {
      element.srcObject = localStream;
    }
  }, [showLocalVideo, localStream]);

  useEffect(() => {
    const element = isVideo ? remoteVideoRef.current : remoteAudioRef.current;
    if (element && remoteStream) {
      if (element.srcObject !== remoteStream) element.srcObject = remoteStream;
      element.volume = 1.0;
      playRemoteMedia(element, remoteStream, speakerMuted);
    }
  }, [remoteStream, isVideo, callState, playRemoteMedia, speakerMuted]);

  useEffect(() => {
    if (!peerConnection) {
      setIceConnectionState('new');
      return;
    }

    const updateIceConnectionState = () => {
      setIceConnectionState(peerConnection.iceConnectionState);
    };
    updateIceConnectionState();
    peerConnection.addEventListener(
      'iceconnectionstatechange',
      updateIceConnectionState
    );
    return () => {
      peerConnection.removeEventListener(
        'iceconnectionstatechange',
        updateIceConnectionState
      );
    };
  }, [peerConnection]);

  useEffect(() => {
    if (callState !== 'connected') {
      setSeconds(0);
      return;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [callState]);

  const formatDuration = (totalSecs) => {
    const mins = Math.floor(totalSecs / 60)
      .toString()
      .padStart(2, '0');
    const secs = (totalSecs % 60).toString().padStart(2, '0');
    return `${mins}:${secs}`;
  };

  const toggleMic = () => {
    if (!localStream) return;
    localStream.getAudioTracks().forEach((track) => {
      track.enabled = micMuted;
    });
    setMicMuted(!micMuted);
  };

  const toggleCam = () => {
    if (!localStream) return;
    localStream.getVideoTracks().forEach((track) => {
      track.enabled = camOff;
    });
    setCamOff(!camOff);
  };

  const toggleSpeaker = () => {
    const element = isVideo ? remoteVideoRef.current : remoteAudioRef.current;
    if (!element) return;
    const muted = !speakerMuted;
    element.muted = muted;
    setSpeakerMuteState({ stream: remoteStream, muted });
  };

  if (!callState || callState === 'idle' || !remoteUser) return null;

  if (callState === 'incoming') {
    return (
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="incoming-call-title"
        ref={dialogRef}
        tabIndex="-1"
        className="fixed top-5 right-5 z-50 w-80 bg-zinc-900/95 backdrop-blur-md border border-emerald-500/40 rounded-2xl p-4 shadow-2xl animate-slide-in-right"
      >
        <div className="flex items-center gap-3.5 mb-4">
          <div className="relative flex items-center justify-center w-12 h-12">
            <span className="absolute inset-0 rounded-full bg-emerald-500/30 animate-sonar" />
            <div className="relative w-11 h-11 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 flex items-center justify-center font-bold text-lg">
              {remoteUser.username[0].toUpperCase()}
            </div>
          </div>
          <div>
            <p id="incoming-call-title" className="text-sm font-semibold text-zinc-100">
              {remoteUser.username}
            </p>
            <p className="text-xs text-emerald-400 flex items-center gap-1.5 mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
              Incoming {isVideo ? 'Video' : 'Voice'} Call...
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={onReject}
            className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-400 text-xs font-semibold transition-all duration-150 active:scale-95 cursor-pointer"
          >
            <PhoneOff className="w-4 h-4" />
            Decline
          </button>
          <button
            onClick={onAccept}
            className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold shadow-lg shadow-emerald-500/20 transition-all duration-150 active:scale-95 cursor-pointer"
          >
            <Phone className="w-4 h-4 animate-pulse" />
            Accept
          </button>
        </div>
      </div>
    );
  }

  const isEnding = ['declined', 'cancelled', 'timed-out', 'failed'].includes(callState);
  const mediaConnected = ['connected', 'completed'].includes(iceConnectionState);
  const mediaStatus = mediaConnected
    ? 'Media connected'
    : iceConnectionState === 'failed'
    ? 'Media connection failed'
    : iceConnectionState === 'disconnected'
    ? 'Reconnecting media...'
    : 'Connecting media...';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="call-person"
      ref={dialogRef}
      tabIndex="-1"
      className={`fixed inset-0 z-50 bg-zinc-950/95 backdrop-blur-md flex flex-col items-center justify-between p-6 ${
        isEnding ? 'animate-modal-exit pointer-events-none' : 'animate-modal-enter'
      }`}
    >
      {!isVideo && remoteStream && !isEnding && (
        <audio ref={remoteAudioRef} autoPlay playsInline aria-label="Remote call audio" />
      )}

      <div className="text-center mt-2">
        <h3 id="call-person" className="text-lg font-semibold text-zinc-100">
          {remoteUser.username}
        </h3>
        <p
          className={`text-xs mt-0.5 font-medium transition-colors duration-300 ${
            isEnding
              ? 'text-red-400'
              : ['requesting-permission', 'ringing', 'connecting'].includes(callState)
              ? 'text-amber-400'
              : 'text-emerald-400'
          }`}
        >
          {isEnding
            ? feedback || 'Call ended'
            : callState === 'requesting-permission'
            ? 'Requesting microphone and camera permission...'
            : callState === 'ringing'
            ? 'Ringing...'
            : callState === 'connecting'
            ? 'Connecting...'
            : `Connected • ${formatDuration(seconds)}`}
        </p>
        {callState === 'connected' && !isEnding && (
          <p
            aria-live="polite"
            className={`text-[11px] mt-1 ${
              mediaConnected
                ? 'text-emerald-400'
                : iceConnectionState === 'failed'
                ? 'text-red-400'
                : 'text-zinc-500'
            }`}
          >
            {mediaStatus}
          </p>
        )}
        {remoteStream && needsPlayback && (
          <button
            type="button"
            className="mt-2 rounded bg-zinc-800 px-3 py-1 text-xs text-zinc-100"
            onClick={() => {
              const element = isVideo
                ? remoteVideoRef.current
                : remoteAudioRef.current;
              if (element) playRemoteMedia(element, remoteStream, speakerMuted);
            }}
          >
            Enable remote audio
          </button>
        )}
      </div>

      <div
        className={`relative w-full max-w-4xl flex-1 my-6 rounded-2xl bg-zinc-900 border overflow-hidden flex items-center justify-center transition-colors duration-300 ${
          isEnding
            ? 'border-red-500/30'
            : callState === 'connected'
            ? 'border-emerald-500/30'
            : 'border-zinc-800'
        }`}
      >
        {isVideo && remoteStream && !isEnding ? (
          <video
            ref={remoteVideoRef}
            muted={false}
            autoPlay
            playsInline
            className="w-full h-full object-cover animate-modal-enter"
          />
        ) : (
          <div className="flex flex-col items-center">
            <div className="relative flex items-center justify-center w-28 h-28 mb-4">
              {callState === 'ringing' && (
                <>
                  <span className="absolute inset-0 rounded-full bg-emerald-500/20 animate-sonar" />
                  <span className="absolute inset-0 rounded-full bg-emerald-500/15 animate-sonar-delayed" />
                </>
              )}
              <div
                className={`relative w-24 h-24 rounded-full flex items-center justify-center font-bold text-3xl transition-all duration-300 ${
                  isEnding
                    ? 'bg-red-500/15 text-red-400 ring-4 ring-red-500/20 scale-95'
                    : 'bg-emerald-500/15 text-emerald-400 ring-4 ring-emerald-500/20'
                }`}
              >
                {remoteUser.username[0].toUpperCase()}
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-xs text-zinc-400">
              {isEnding ? (
                <span className="text-red-400 font-medium">Disconnecting stream...</span>
              ) : (
                <>
                  <Volume2 className="w-4 h-4 text-emerald-400 animate-pulse" />
                  <span>
                    {callState === 'ringing'
                      ? 'Waiting for answer...'
                      : callState === 'requesting-permission'
                      ? 'Waiting for media permission...'
                      : callState === 'connecting'
                      ? 'Connecting call media...'
                      : mediaConnected ? 'Voice Active' : 'Waiting for remote media...'}
                  </span>
                </>
              )}
            </div>
          </div>
        )}

        {showLocalVideo && (
          <video
            ref={localVideoRef}
            autoPlay
            muted
            playsInline
            className="w-44 h-32 object-cover rounded-xl border-2 border-zinc-700 shadow-xl absolute bottom-4 right-4 bg-black animate-slide-in-right"
          />
        )}
      </div>

      <div className="flex items-center gap-4 mb-2">
        <button
          onClick={toggleMic}
          disabled={isEnding || !localStream}
          title={!localStream
            ? 'Microphone control is unavailable until local media is ready'
            : micMuted ? 'Unmute Mic' : 'Mute Mic'}
          aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
          aria-describedby="call-controls-help"
          className={`p-4 rounded-full transition-all duration-150 active:scale-90 cursor-pointer ${
            micMuted
              ? 'bg-red-500/20 text-red-400 border border-red-500/30'
              : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100'
          }`}
        >
          {micMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
        </button>

        <button
          onClick={toggleSpeaker}
          disabled={isEnding || !remoteStream}
          title={!remoteStream
            ? 'Speaker control is available when remote media connects'
            : speakerMuted ? 'Unmute Speaker' : 'Mute Speaker'}
          aria-label={speakerMuted ? 'Unmute speaker' : 'Mute speaker'}
          aria-describedby="call-controls-help"
          className={`p-4 rounded-full transition-all duration-150 active:scale-90 cursor-pointer disabled:opacity-40 ${
            speakerMuted
              ? 'bg-red-500/20 text-red-400 border border-red-500/30'
              : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100'
          }`}
        >
          {speakerMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
        </button>

        {isVideo && (
          <button
            onClick={toggleCam}
            disabled={isEnding || !localStream}
            title={!localStream
              ? 'Camera control is unavailable until local media is ready'
              : camOff ? 'Turn Camera On' : 'Turn Camera Off'}
            aria-label={camOff ? 'Turn camera on' : 'Turn camera off'}
            aria-describedby="call-controls-help"
            className={`p-4 rounded-full transition-all duration-150 active:scale-90 cursor-pointer ${
              camOff
                ? 'bg-red-500/20 text-red-400 border border-red-500/30'
                : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100'
            }`}
          >
            {camOff ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
          </button>
        )}

        <button
          onClick={onEnd}
          disabled={isEnding}
          title="End Call"
          aria-label="Hang up call"
          className="p-4 rounded-full bg-red-500 hover:bg-red-400 text-white shadow-lg shadow-red-500/25 transition-all duration-150 active:scale-90 cursor-pointer"
        >
          <PhoneOff className="w-5 h-5" />
        </button>
      </div>
      <p id="call-controls-help" className="text-center text-[11px] text-zinc-500">
        {!localStream
          ? 'Microphone and camera controls are disabled until local media is available.'
          : !remoteStream
          ? 'Speaker control is disabled until remote media connects.'
          : ''}
      </p>
    </div>
  );
}