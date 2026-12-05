"use client";

import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Monitor, MonitorOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import type { CallState } from "./ChatLayout";

type Props = {
  call: CallState;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  muted: boolean;
  cameraOff: boolean;
  sharing: boolean;
  onAccept: () => Promise<void>;
  onDecline: () => void;
  onHangUp: () => void;
  onMute: () => void;
  onCamera: () => void;
  onShare: () => void;
};

export function CallPanel(props: Props) {
  const { call, onAccept, onDecline } = props;
  const [answering, setAnswering] = useState(false);
  const name = call.peerUser?.name ?? "Chatty contact";
  const video = call.type === "video";
  const Icon = video ? Video : Phone;

  if (call.status === "incoming") {
    return <Dialog title={video ? "Incoming video call" : "Incoming voice call"} closeButton={false}
      onClose={() => { if (!answering) onDecline(); }}>
      <div className="incoming-person">
        <Avatar name={name} image={call.peerUser?.avatarUrl} size="lg" />
        <strong>{name}</strong>
      </div>
      <div className="incoming-actions">
        <button type="button" className="btn-secondary danger-text" disabled={answering} onClick={onDecline}><PhoneOff size={17} />Decline</button>
        <button type="button" className="btn-primary" disabled={answering} onClick={async () => {
          setAnswering(true);
          try { await onAccept(); } finally { setAnswering(false); }
        }}><Icon size={17} />{answering ? "Connecting…" : "Accept"}</button>
      </div>
    </Dialog>;
  }

  return <ConnectedCall {...props} name={name} />;
}

function ConnectedCall({ call, name, localStream, remoteStream, muted, cameraOff, sharing, onHangUp, onMute, onCamera, onShare }: Props & { name: string }) {
  const video = call.type === "video";
  const remoteVideo = useRef<HTMLVideoElement>(null);
  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteAudio = useRef<HTMLAudioElement>(null);
  const [seconds, setSeconds] = useState(0);
  const active = call.status === "active";
  const clock = [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");

  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    const interval = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(interval);
  }, [active]);
  useEffect(() => {
    if (remoteAudio.current) remoteAudio.current.srcObject = remoteStream;
    if (remoteVideo.current) remoteVideo.current.srcObject = remoteStream;
  }, [remoteStream]);
  useEffect(() => {
    if (localVideo.current) localVideo.current.srcObject = localStream;
  }, [localStream]);

  return <section className="call-panel" aria-label={video ? "Video call" : "Voice call"} data-video={video}>
    <audio ref={remoteAudio} autoPlay />
    <header className="call-heading">
      <Avatar name={name} image={call.peerUser?.avatarUrl} />
      <div><h2>{name}</h2><p role="status">{active ? (video ? "Video call connected" : "Voice call connected") : "Calling…"}</p></div>
      {active && <time className="call-time" aria-label="Call duration">{clock}</time>}
    </header>
    {video && <div className="call-stage">
      {remoteStream
        ? <video ref={remoteVideo} autoPlay muted playsInline aria-label="Remote camera" />
        : <div className="call-placeholder"><Video size={24} /><span>Waiting for video</span></div>}
      {localStream && <div className="call-self">
        <video ref={localVideo} autoPlay muted playsInline aria-label="Local camera preview" />
        <span>{sharing ? "Your screen" : cameraOff ? "Camera off" : "You"}</span>
      </div>}
    </div>}
    <div className="call-actions">
      <button type="button" className="btn-secondary" aria-pressed={muted} onClick={onMute}
        title={muted ? "Unmute microphone" : "Mute microphone"} aria-label={muted ? "Unmute microphone" : "Mute microphone"}>
        {muted ? <MicOff size={18} /> : <Mic size={18} />}<span>{muted ? "Unmute" : "Mute"}</span>
      </button>
      {video && <>
        <button type="button" className="btn-secondary" aria-pressed={cameraOff} onClick={onCamera} disabled={sharing}
          title={cameraOff ? "Turn camera on" : "Turn camera off"} aria-label={cameraOff ? "Turn camera on" : "Turn camera off"}>
          {cameraOff ? <VideoOff size={18} /> : <Video size={18} />}<span>Camera</span>
        </button>
        <button type="button" className="btn-secondary" aria-pressed={sharing} onClick={onShare}
          title={sharing ? "Stop sharing screen" : "Share screen"} aria-label={sharing ? "Stop sharing screen" : "Share screen"}>
          {sharing ? <MonitorOff size={18} /> : <Monitor size={18} />}<span>{sharing ? "Stop share" : "Share"}</span>
        </button>
      </>}
      <button type="button" className="btn-secondary call-end" onClick={onHangUp}><PhoneOff size={18} /><span>Hang up</span></button>
    </div>
  </section>;
}
