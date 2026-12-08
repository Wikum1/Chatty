"use client";

import { useEffect, useRef, useState } from "react";
import { AudioLines, Maximize, Mic, MicOff, Minimize, Monitor, MonitorOff, Phone, PhoneOff,
  PictureInPicture2, Settings2, Signal, Video, VideoOff } from "lucide-react";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import type { CallingView } from "@/lib/calling";
import type { User } from "@/lib/types";
import type { CallSession } from "./call-session";
import { CallCaptions } from "./CallCaptions";
import type { VideoEffect } from "@/lib/camera-effects";

type Props = {
  call: CallingView;
  peer?: Pick<User, "name" | "avatarUrl">;
  session: CallSession;
};
type OutputAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
type PipVideo = HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> };

const statusText = {
  outgoing: "Getting your devices ready…",
  incoming: "Incoming call",
  ringing: "Ringing…",
  connecting: "Connecting…",
  connected: "Connected",
  reconnecting: "Reconnecting…"
} as const;

export function CallPanel({ call, peer, session }: Props) {
  const name = peer?.name ?? "Chatty contact";
  const video = call.mode === "video";
  const Icon = video ? Video : Phone;

  if (call.status === "incoming") {
    return <Dialog title={video ? "Incoming video call" : "Incoming voice call"} closeButton={false}
      onClose={() => session.end()}>
      <div className="incoming-person incoming-call">
        <div className="incoming-avatar"><Avatar name={name} image={peer?.avatarUrl} size="lg" /></div>
        <strong>{name}</strong>
      </div>
      {call.error && <p className="form-error" role="alert">{call.error}</p>}
      <div className="incoming-actions">
        <button type="button" className="btn-secondary danger-text" onClick={() => session.end()}><PhoneOff size={17} />Decline</button>
        <button type="button" className="btn-primary" disabled={call.busy} onClick={() => void session.accept()}>
          <Icon size={17} />{call.busy ? "Getting ready…" : "Accept"}
        </button>
      </div>
      {video && <button type="button" className="btn-secondary incoming-voice-only" disabled={call.busy}
        onClick={() => void session.accept(true)}><Phone size={16} />Answer with voice only</button>}
    </Dialog>;
  }

  return <ActiveCall call={call} peer={peer} session={session} />;
}

function ActiveCall({ call, peer, session }: Props) {
  const name = peer?.name ?? "Chatty contact";
  const remoteVideo = useRef<PipVideo>(null);
  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteAudio = useRef<OutputAudio>(null);
  const [mode, setMode] = useState<"floating" | "expanded" | "minimized">("floating");
  const [settings, setSettings] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [output, setOutput] = useState("");
  const [mic, setMic] = useState<string>();
  const [camera, setCamera] = useState<string>();
  const [deviceError, setDeviceError] = useState("");
  const [seconds, setSeconds] = useState(0);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [showCaptions, setShowCaptions] = useState(false);
  const visualCall = call.camera || call.sharing || call.peerVideo || (!call.connectedAt && call.mode === "video");
  const showVideo = mode !== "minimized" && visualCall;
  const mayChangeMedia = call.status === "connected";
  const canShare = typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";
  const canPip = typeof document !== "undefined" && document.pictureInPictureEnabled && call.peerVideo;
  const clock = [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");
  const status = call.status === "connected" ? (visualCall ? "Video call connected" : "Voice call connected") : statusText[call.status];

  useEffect(() => {
    if (!call.connectedAt) return;
    const at = call.connectedAt;
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - at) / 1000)));
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [call.connectedAt]);

  useEffect(() => {
    const audio = remoteAudio.current;
    if (!audio || !call.remoteStream) return;
    audio.srcObject = call.remoteStream;
    let alive = true;
    void audio.play().then(() => { if (alive) setAudioBlocked(false); }).catch(() => { if (alive) setAudioBlocked(true); });
    return () => { alive = false; audio.srcObject = null; };
  }, [call.remoteStream]);

  useEffect(() => {
    const remote = remoteVideo.current;
    const local = localVideo.current;
    if (remote) remote.srcObject = call.remoteStream;
    if (local) local.srcObject = call.localStream;
    return () => {
      if (remote) remote.srcObject = null;
      if (local) local.srcObject = null;
    };
  }, [call.localStream, call.remoteStream, call.peerVideo, showVideo]);

  useEffect(() => {
    if (!settings || !navigator.mediaDevices?.enumerateDevices) return;
    let alive = true;
    async function refresh() {
      try {
        const value = await navigator.mediaDevices.enumerateDevices();
        if (alive) setDevices(value);
      } catch {
        if (alive) setDeviceError("The browser could not list call devices.");
      }
    }
    void refresh();
    navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => { alive = false; navigator.mediaDevices.removeEventListener("devicechange", refresh); };
  }, [settings]);

  async function changeOutput(id: string) {
    setDeviceError("");
    try {
      await remoteAudio.current?.setSinkId?.(id);
      setOutput(id);
    } catch {
      setDeviceError("The browser could not switch to this audio output.");
    }
  }

  async function pip() {
    setDeviceError("");
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await remoteVideo.current?.requestPictureInPicture?.();
    } catch {
      setDeviceError("Picture-in-picture is unavailable for this video.");
    }
  }

  const quality = call.quality?.roundTripMs != null
    ? (call.quality.roundTripMs < 150 ? "Good" : call.quality.roundTripMs < 350 ? "Fair" : "Poor") + " connection"
    : call.quality ? "Connection active" : null;

  return <section className="call-panel" aria-label={showVideo ? "Video call" : "Voice call"} data-video={showVideo} data-mode={mode}
    onKeyDown={(event) => { if (event.key === "Escape" && mode === "expanded") setMode("floating"); }}>
    <audio ref={remoteAudio} autoPlay />
    <header className="call-heading">
      <Avatar name={name} image={peer?.avatarUrl} />
      <div><h2>{name}</h2><p role="status">{status}</p></div>
      {call.connectedAt && <time className="call-time" aria-label="Call duration">{clock}</time>}
      <div className="call-header-actions">
        {mode !== "minimized" && <button type="button" className="icon-button" aria-label="Minimize call"
          title="Minimize call" onClick={() => { setSettings(false); setMode("minimized"); }}><Minimize size={16} /></button>}
        <button type="button" className="icon-button" aria-label={mode === "floating" ? "Expand call" : "Restore call"}
          title={mode === "floating" ? "Expand call" : "Restore call"}
          onClick={() => setMode(mode === "floating" ? "expanded" : "floating")}>{mode === "expanded" ? <Minimize size={16} /> : <Maximize size={16} />}</button>
      </div>
    </header>
    {showVideo && <div className="call-stage">
      {call.peerVideo && call.remoteStream ? (
        <video ref={remoteVideo} autoPlay muted playsInline aria-label={call.peerSharing ? "Remote shared screen" : "Remote camera"} />
      ) : <div className="call-placeholder"><VideoOff size={23} /><span>{call.status === "connected" ? "Their camera is off" : "Waiting for video"}</span></div>}
      {(call.camera || call.sharing) && <div className="call-self">
        <video ref={localVideo} autoPlay muted playsInline aria-label="Local camera preview" />
        <span>{call.sharing ? "Your screen" : "You"}</span>
      </div>}
    </div>}
    {mode !== "minimized" && !showVideo && <div className="call-voice-preview"><AudioLines size={26} aria-hidden="true" /></div>}
    {mode !== "minimized" && quality && <p className="call-quality" title={
      call.quality?.roundTripMs == null ? undefined : call.quality.roundTripMs + " ms round trip"
    }><Signal size={14} />{quality}{call.quality?.relay && " · Relay"}</p>}
    {audioBlocked && <button className="btn-secondary mx-2" type="button" onClick={() => {
      void remoteAudio.current?.play().then(() => setAudioBlocked(false)).catch(() => {});
    }}>Enable call audio</button>}
    {(call.error || deviceError) && <p className="form-error mx-2" role="alert">{call.error || deviceError}</p>}
    {showCaptions && mayChangeMedia && mode !== "minimized" && <CallCaptions streams={[
      ...(call.localStream ? [{ id: 0, name: "You", stream: call.localStream }] : []),
      ...(call.remoteStream ? [{ id: call.peerId, name, stream: call.remoteStream }] : [])
    ]} />}
    <div className="call-actions">
      {call.localStream && <button type="button" className="btn-secondary" aria-pressed={call.muted} onClick={() => session.mute()}
        title={call.muted ? "Unmute microphone" : "Mute microphone"} aria-label={call.muted ? "Unmute microphone" : "Mute microphone"}>
        {call.muted ? <MicOff size={17} /> : <Mic size={17} />}<span>{call.muted ? "Unmute" : "Mute"}</span>
      </button>}
      {mode !== "minimized" && mayChangeMedia && <>
        <button type="button" className="btn-secondary" aria-pressed={call.camera} onClick={() => void session.toggleCamera()}
          disabled={call.busy || call.sharing}
          title={call.camera ? "Turn camera off" : "Turn camera on"} aria-label={call.camera ? "Turn camera off" : "Turn camera on"}>
          {call.camera ? <Video size={17} /> : <VideoOff size={17} />}<span>{call.camera ? "Camera on" : "Camera off"}</span>
        </button>
        {canShare && <button type="button" className="btn-secondary" aria-pressed={call.sharing} disabled={call.busy}
          onClick={() => void session.share()} title={call.sharing ? "Stop sharing screen" : "Share screen"}>
          {call.sharing ? <MonitorOff size={17} /> : <Monitor size={17} />}<span>{call.sharing ? "Stop sharing" : "Share screen"}</span>
        </button>}
        <button type="button" className="btn-secondary" aria-expanded={settings} aria-label="Call devices" title="Call devices"
          onClick={() => setSettings((value) => !value)}><Settings2 size={17} /></button>
        <button type="button" className="btn-secondary" aria-expanded={showCaptions}
          onClick={() => setShowCaptions(!showCaptions)}>Captions</button>
        {canPip && <button type="button" className="btn-secondary" aria-label="Picture-in-picture" title="Picture-in-picture"
          onClick={() => void pip()}><PictureInPicture2 size={17} /></button>}
      </>}
      <button type="button" className="btn-secondary call-end" onClick={() => session.end()}><PhoneOff size={17} />
        <span>{call.status === "outgoing" || call.status === "ringing" ? "Cancel call" : "Hang up"}</span>
      </button>
    </div>
    {settings && mode !== "minimized" && <div className="call-device-controls">
      {call.camera && !call.sharing && <label className="field-label">Background effect
        <select className="form-input" value={call.effect} disabled={call.busy || !mayChangeMedia}
          onChange={(event) => void session.applyEffect(event.target.value as VideoEffect)}>
          <option value="off">Original camera</option><option value="blur">Blur background</option><option value="background">Virtual studio background</option>
        </select>
      </label>}
      {typeof navigator !== "undefined" && navigator.mediaDevices?.getSupportedConstraints().noiseSuppression &&
        <label className="setting-check"><input type="checkbox" checked={call.noiseSuppression} disabled={call.busy || !mayChangeMedia}
          onChange={(event) => void session.setNoiseSuppression(event.target.checked)} /> Noise suppression</label>}
      {(["audioinput", "videoinput", "audiooutput"] as const).map((kind) => {
        if (kind === "audiooutput" && !remoteAudio.current?.setSinkId) return null;
        const available = devices.filter((device) => device.kind === kind && device.deviceId && device.deviceId !== "default");
        const label = kind === "audioinput" ? "Microphone" : kind === "videoinput" ? "Camera" : "Audio output";
        const value = kind === "audioinput" ? mic ?? "" : kind === "videoinput" ? camera ?? "" : output;
        return <label className="field-label" key={kind}>{label}
          <select className="form-input" value={value} disabled={call.busy || !mayChangeMedia || (kind === "videoinput" && call.sharing)} onChange={(event) => {
            const id = event.target.value;
            if (kind === "audiooutput") void changeOutput(id);
            else {
              if (kind === "audioinput") setMic(id); else setCamera(id);
              void session.chooseDevice(kind, id);
            }
          }}>
            <option value="">System default</option>
            {available.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || label + " " + (index + 1)}</option>)}
          </select>
        </label>;
      })}
    </div>}
  </section>;
}
