"use client";

import { useEffect, useRef, useState } from "react";
import { AudioLines, Mic, MicOff, PhoneOff, PictureInPicture2, Signal, Video, VideoOff } from "lucide-react";
import type { Socket } from "socket.io-client";
import { Avatar } from "@/components/common/Avatar";
import { Dialog } from "@/components/common/Dialog";
import { useToast } from "@/contexts/ToastContext";
import type { CallMode } from "@/lib/calling";
import type { Chat } from "@/lib/types";
import { GroupCallSession, type GroupInvite, type GroupView } from "./group-call-session";
import { CallCaptions } from "./CallCaptions";
import type { VideoEffect } from "@/lib/camera-effects";

export function useGroupCalling(socket: Socket | null, userId?: number) {
  const [current, setCurrent] = useState<GroupView | null>(null);
  const [invite, setInvite] = useState<GroupInvite | null>(null);
  const groupSession = useRef<GroupCallSession | null>(null);
  const notify = useToast();

  useEffect(() => {
    if (!socket || !userId) return;
    const session = new GroupCallSession(socket, userId, setCurrent, (invitation, removed) => {
      setInvite((previous) => removed && previous?.id !== removed ? previous : invitation);
    }, (message) => notify(message, "error"));
    groupSession.current = session;
    return () => {
      session.dispose();
      if (groupSession.current === session) {
        groupSession.current = null;
        setCurrent(null);
        setInvite(null);
      }
    };
  }, [socket, userId, notify]);

  return { current, invite, groupSession };
}

export function GroupCallLauncher({ chat, session, invite, onClose }: {
  chat: Chat; session: GroupCallSession; invite?: GroupInvite; onClose: () => void;
}) {
  const [existing, setExisting] = useState<GroupInvite | null>(invite ?? null);
  const [loading, setLoading] = useState(!invite);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (invite) return;
    let live = true;
    void session.lookup(chat.id).then((value) => { if (live) setExisting(value); })
      .catch((cause) => { if (live) setError(cause instanceof Error ? cause.message : "Could not check the room."); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [chat.id, session, invite]);

  async function enter(mode: CallMode) {
    if (joining) return;
    setJoining(true);
    await session.enter(chat.id, mode, existing ?? undefined);
    onClose();
  }

  return <Dialog title={existing ? "Join group call" : "Start a group call"} onClose={() => { if (!joining) onClose(); }}>
    <p className="muted">{chat.title || "Group chat"}</p>
    {loading && <p className="muted" role="status">Checking for an active call…</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {!loading && !error && <div className="feature-actions mt-3">
      {existing ? <>
        <button className="btn-primary" type="button" disabled={joining} onClick={() => void enter("voice")}>Join with microphone</button>
        {existing.mode === "video" && <button className="btn-secondary" type="button" disabled={joining} onClick={() => void enter("video")}>Join with camera</button>}
      </> : <>
        <button className="btn-primary" type="button" disabled={joining} onClick={() => void enter("voice")}>Start group voice call</button>
        <button className="btn-secondary" type="button" disabled={joining} onClick={() => void enter("video")}>Start group video call</button>
      </>}
    </div>}
  </Dialog>;
}

function MemberVideo({ name, stream, local, disconnected, enabled, register }: {
  name: string; stream: MediaStream | null; local?: boolean; disconnected?: boolean; enabled?: boolean;
  register?: (element: HTMLVideoElement | null) => void;
}) {
  const element = useRef<HTMLVideoElement>(null);
  const [playback, setPlayback] = useState(true);
  const [hasVideo, setHasVideo] = useState(false);

  useEffect(() => {
    const video = element.current;
    if (!stream || !video) return;
    video.srcObject = stream;
    let live = true;
    const refresh = () => {
      if (live) setHasVideo(stream.getVideoTracks().some((track) => !track.muted && track.readyState === "live"));
    };
    const subscribe = ({ track }: MediaStreamTrackEvent) => {
      track.addEventListener("unmute", refresh);
      track.addEventListener("mute", refresh);
      track.addEventListener("ended", refresh);
      refresh();
    };
    for (const track of stream.getVideoTracks()) subscribe({ track } as MediaStreamTrackEvent);
    stream.addEventListener("addtrack", subscribe);
    stream.addEventListener("removetrack", refresh);
    void video.play().then(() => { if (live) setPlayback(true); }).catch(() => { if (live) setPlayback(false); });
    return () => {
      live = false;
      video.srcObject = null;
      stream.removeEventListener("addtrack", subscribe);
      stream.removeEventListener("removetrack", refresh);
      for (const track of stream.getTracks()) {
        track.removeEventListener("mute", refresh);
        track.removeEventListener("unmute", refresh);
        track.removeEventListener("ended", refresh);
      }
    };
  }, [stream]);

  useEffect(() => {
    register?.(element.current);
    return () => register?.(null);
  }, [register]);

  return <figure className="group-call-tile" data-camera={hasVideo && enabled !== false}>
    <video ref={element} autoPlay muted={local} playsInline aria-label={name + " camera"} />
    {(!hasVideo || enabled === false) && <Avatar name={name} />}
    <figcaption>{name}{disconnected && <span> · Reconnecting</span>}</figcaption>
    {!playback && !local && <button type="button" className="btn-secondary" onClick={() => {
      void element.current?.play().then(() => setPlayback(true)).catch(() => {});
    }}>Enable audio</button>}
  </figure>;
}

export function GroupCallPanel({ view, chat, userId, session }: {
  view: GroupView; chat?: Chat; userId: number; session: GroupCallSession;
}) {
  const [minimized, setMinimized] = useState(false);
  const [error, setError] = useState("");
  const [showCaptions, setShowCaptions] = useState(false);
  const [effectsBusy, setEffectsBusy] = useState(false);
  const pipSource = useRef<HTMLVideoElement | null>(null);
  const firstPeer = view.peers.find(({ status, stream }) => status === "connected" && stream.getVideoTracks().some((track) => !track.muted));
  const nameOf = (id: number) => id === userId ? "You" : chat?.members.find((entry) => entry.userId === id)?.user.name ?? "Group member";
  const connection = view.roundTripMs == null ? "" : view.roundTripMs < 150 ? "Good connection" : view.roundTripMs < 350 ? "Fair connection" : "Poor connection";
  const connected = view.peers.filter((peer) => peer.status === "connected").length;

  async function pip() {
    setError("");
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else {
        if (!pipSource.current?.videoWidth) throw Error("Wait for a remote camera to turn on.");
        await pipSource.current.requestPictureInPicture();
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Picture-in-picture is unavailable."); }
  }

  return <section className="call-panel group-call-panel" data-mode={minimized ? "minimized" : "floating"} aria-label="Group call">
    <header className="call-heading">
      <Avatar name={chat?.title || "Group call"} />
      <div><h2>{chat?.title || "Group call"}</h2><p role="status">{view.reconnecting ? "Reconnecting group call…" :
        connected ? `${view.call.participants.length} participants` : "Waiting for other participants"}</p></div>
      <button type="button" className="icon-button" aria-pressed={minimized} onClick={() => setMinimized(!minimized)}>
        {minimized ? "Restore" : "Minimize"}
      </button>
    </header>
    <div className="group-call-grid" data-minimized={minimized}>
      {view.call.participants.map((person) => {
        const local = person.userId === userId;
        const peer = view.peers.find(({ userId }) => userId === person.userId);
        const name = nameOf(person.userId);
        return <MemberVideo key={person.userId} name={name} stream={local ? view.local : peer?.stream ?? null}
          enabled={local ? view.video : undefined} local={local} disconnected={!person.available}
          register={person.userId === firstPeer?.userId ? (element) => { pipSource.current = element; } : undefined} />;
      })}
    </div>
    {!minimized && connection && <p className="call-quality" title={view.roundTripMs + " ms round trip"}><Signal size={15} />{connection}</p>}
    {showCaptions && !minimized && <CallCaptions streams={[
      { id: userId, name: "You", stream: view.local },
      ...view.peers.map(({ userId: id, stream }) => ({ id, name: nameOf(id), stream }))
    ]} />}
    {!minimized && view.video && <div className="call-accessibility">
      <label className="field-label">Background effect<select className="form-input" value={view.effect} disabled={effectsBusy}
        onChange={(event) => {
          const effect = event.target.value as VideoEffect;
          setEffectsBusy(true);
          void session.applyEffect(effect).finally(() => setEffectsBusy(false));
        }}>
        <option value="off">Original camera</option><option value="blur">Blur background</option><option value="background">Virtual studio background</option>
      </select></label>
    </div>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="call-actions">
      <button type="button" className="btn-secondary" aria-pressed={view.muted} onClick={() => session.mute()}>
        {view.muted ? <MicOff size={17} /> : <Mic size={17} />}{view.muted ? "Unmute" : "Mute"}
      </button>
      {!minimized && view.local.getVideoTracks().length > 0 && <button type="button" className="btn-secondary" aria-pressed={view.video} onClick={() => session.camera()}>
        {view.video ? <Video size={17} /> : <VideoOff size={17} />}{view.video ? "Camera on" : "Camera off"}
      </button>}
      {!minimized && navigator.mediaDevices?.getSupportedConstraints().noiseSuppression && <button type="button" className="btn-secondary"
        aria-pressed={view.noiseSuppression} onClick={() => void session.setNoiseSuppression(!view.noiseSuppression)}><AudioLines size={17} />Noise suppression</button>}
      {!minimized && <button type="button" className="btn-secondary" aria-expanded={showCaptions} onClick={() => setShowCaptions(!showCaptions)}>Captions</button>}
      {!minimized && typeof document !== "undefined" && document.pictureInPictureEnabled && firstPeer && <button type="button" className="btn-secondary"
        aria-label="Group call picture-in-picture" onClick={() => void pip()}><PictureInPicture2 size={17} /></button>}
      <button type="button" className="btn-secondary call-end" onClick={() => session.end()}><PhoneOff size={17} />Leave call</button>
    </div>
  </section>;
}
