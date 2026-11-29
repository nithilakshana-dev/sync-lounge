import { useState, useEffect, useRef } from 'react';
import {
  Phone,
  PhoneOff,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react';

export default function CallOverlay({
  callState,
  remoteUser,
  isVideo,
  localStream,
  remoteStream,
  onAccept,
  onReject,
  onEnd,
}) {
  const [micMuted, setMicMuted] = useState(false);
  const [camOff, setCamOff] = useState(!isVideo);
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const remoteAudioRef = useRef(null);

  useEffect(() => {
    if (localVideoRef.current && localStream) {
      localVideoRef.current.srcObject = localStream;
    }
  }, [localStream, callState]);

  useEffect(() => {
    if (remoteVideoRef.current && remoteStream) {
      remoteVideoRef.current.srcObject = remoteStream;
    }
    if (remoteAudioRef.current && remoteStream) {
      remoteAudioRef.current.srcObject = remoteStream;
    }
  }, [remoteStream, callState]);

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

  if (!callState || !remoteUser) return null;

  if (callState === 'incoming') {
    return (
      <div className="fixed top-5 right-5 z-50 w-80 bg-zinc-900 border border-emerald-500/40 rounded-2xl p-4 shadow-2xl animate-bounce">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-11 h-11 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-bold text-lg">
            {remoteUser.username[0].toUpperCase()}
          </div>
          <div>
            <p className="text-sm font-semibold text-zinc-100">
              {remoteUser.username}
            </p>
            <p className="text-xs text-emerald-400">
              Incoming {isVideo ? 'Video' : 'Voice'} Call...
            </p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={onReject}
            className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-400 text-xs font-semibold transition cursor-pointer"
          >
            <PhoneOff className="w-4 h-4" />
            Decline
          </button>
          <button
            onClick={onAccept}
            className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs font-semibold transition cursor-pointer"
          >
            <Phone className="w-4 h-4" />
            Accept
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/95 backdrop-blur-md flex flex-col items-center justify-between p-6">
      <audio ref={remoteAudioRef} autoPlay playsInline />

      <div className="text-center mt-2">
        <h3 className="text-lg font-semibold text-zinc-100">
          {remoteUser.username}
        </h3>
        <p className="text-xs text-emerald-400 mt-0.5">
          {callState === 'calling' ? 'Ringing...' : 'Connected • End-to-End P2P'}
        </p>
      </div>

      <div className="relative w-full max-w-4xl flex-1 my-6 rounded-2xl bg-zinc-900 border border-zinc-800 overflow-hidden flex items-center justify-center">
        {isVideo && remoteStream ? (
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="flex flex-col items-center">
            <div className="w-24 h-24 rounded-full bg-emerald-500/15 text-emerald-400 flex items-center justify-center font-bold text-3xl mb-3 ring-4 ring-emerald-500/20">
              {remoteUser.username[0].toUpperCase()}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-zinc-400">
              <Volume2 className="w-4 h-4 text-emerald-400 animate-pulse" />
              <span>{callState === 'calling' ? 'Waiting for answer...' : 'Voice Active'}</span>
            </div>
          </div>
        )}

        {isVideo && localStream && !camOff && (
          <video
            ref={localVideoRef}
            autoPlay
            muted
            playsInline
            className="w-44 h-32 object-cover rounded-xl border-2 border-zinc-700 shadow-xl absolute bottom-4 right-4 bg-black"
          />
        )}
      </div>

      <div className="flex items-center gap-4 mb-2">
        <button
          onClick={toggleMic}
          title={micMuted ? 'Unmute Mic' : 'Mute Mic'}
          className={`p-4 rounded-full transition cursor-pointer ${
            micMuted
              ? 'bg-red-500/20 text-red-400 border border-red-500/30'
              : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100'
          }`}
        >
          {micMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
        </button>

        {isVideo && (
          <button
            onClick={toggleCam}
            title={camOff ? 'Turn Camera On' : 'Turn Camera Off'}
            className={`p-4 rounded-full transition cursor-pointer ${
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
          title="End Call"
          className="p-4 rounded-full bg-red-500 hover:bg-red-400 text-white shadow-lg shadow-red-500/20 transition cursor-pointer"
        >
          <PhoneOff className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
}