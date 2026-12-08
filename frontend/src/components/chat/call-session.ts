import type { Socket } from "socket.io-client";
import { apiFetch } from "@/lib/api";
import { callOutcomeText, type CallingView, type CallMode, type CallOutcome, type CallSnapshot } from "@/lib/calling";
import type { ProcessedCamera, VideoEffect } from "@/lib/camera-effects";

type Candidate = { generation: number; candidate: RTCIceCandidateInit };
type Signal = { id: string } & (
  { kind: "offer" | "answer"; generation: number; sdp: string } | { kind: "candidate"; generation: number; candidate: RTCIceCandidateInit }
);
type Runtime = {
  view: CallingView;
  pc?: RTCPeerConnection;
  microphone?: MediaStreamTrack;
  camera?: MediaStreamTrack;
  display?: MediaStreamTrack;
  processed?: ProcessedCamera;
  cameraId?: string;
  micId?: string;
  generation: number;
  remoteGeneration: number;
  announcedGeneration: number;
  connectedGeneration: number;
  localIce: Candidate[];
  remoteIce: Candidate[];
  signaling: Promise<void>;
  offerQueued: boolean;
  inviting: boolean;
  accepted: boolean;
  timers: {
    recovery?: ReturnType<typeof setTimeout>; recoveryDeadline?: ReturnType<typeof setTimeout>;
    offline?: ReturnType<typeof setTimeout>; stats?: ReturnType<typeof setInterval>;
  };
};
type Reply = { ok: boolean; code?: string; messageText?: string; call?: CallSnapshot | null };

function stopStream(stream: MediaStream | undefined) {
  stream?.getTracks().forEach((track) => track.stop());
}

function failureText(error: unknown, video: boolean) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return video ? "Allow camera and microphone access to start video. You can also use voice only."
        : "Allow microphone access in your browser to continue.";
    }
    if (error.name === "NotFoundError" || error.name === "OverconstrainedError") {
      return video ? "No usable camera or microphone was found." : "No usable microphone was found.";
    }
    if (error.name === "NotReadableError") return "The selected device may be in use. Check it and try again.";
  }
  return error instanceof Error ? error.message : "The call could not access its media devices.";
}

export class CallSession {
  private readonly device = crypto.randomUUID();
  private current: Runtime | undefined;
  private disposed = false;
  private ice: { value: RTCConfiguration; until: number } | undefined;
  private endedWhileOffline: { id: string; reason: "ended" | "cancelled" | "declined" } | undefined;

  constructor(private socket: Socket, private render: (call: CallingView | null) => void,
    private notice: (message: string, type?: "error" | "info") => void) {
    socket.on("call:state", this.receiveState);
    socket.on("call:signal", this.receiveSignal);
    socket.on("call:restart", this.receiveRestart);
    socket.on("call:finished", this.receiveFinished);
    socket.on("call:dismiss", this.receiveDismiss);
    socket.on("disconnect", this.disconnected);
    socket.on("connect", this.reconnected);
    if (socket.connected) void this.reconnected();
  }

  private async request(event: string, payload: object) {
    if (!this.socket.connected) throw Error("Calling is reconnecting. Try again in a moment.");
    const reply: Reply = await this.socket.timeout(6500).emitWithAck(event, { ...payload, device: this.device });
    if (!reply.ok) throw Object.assign(Error(reply.messageText || "The call action could not be completed."), { code: reply.code });
    return reply;
  }

  private live(call: Runtime) {
    return !this.disposed && this.current === call;
  }

  private paint(call: Runtime, changes: Partial<CallingView> = {}) {
    if (!this.live(call)) return;
    call.view = { ...call.view, ...changes };
    this.render(call.view);
  }

  private make(view: CallSnapshot): Runtime {
    return {
      view: { ...view, localStream: null, remoteStream: null, muted: false, camera: false, sharing: false, busy: false, error: "",
        quality: null, effect: "off", noiseSuppression: true },
      generation: 0, remoteGeneration: 0, announcedGeneration: 0, connectedGeneration: 0,
      localIce: [], remoteIce: [], signaling: Promise.resolve(), offerQueued: false, inviting: false, accepted: false, timers: {}
    };
  }

  private release(call: Runtime) {
    if (this.current !== call) return;
    this.current = undefined;
    clearTimeout(call.timers.recovery);
    clearTimeout(call.timers.recoveryDeadline);
    clearTimeout(call.timers.offline);
    clearInterval(call.timers.stats);
    if (call.display) call.display.onended = null;
    call.processed?.close();
    for (const track of [call.microphone, call.camera, call.display]) track?.stop();
    if (call.pc) {
      call.pc.onicecandidate = null;
      call.pc.ontrack = null;
      call.pc.onconnectionstatechange = null;
      call.pc.oniceconnectionstatechange = null;
      for (const receiver of call.pc.getReceivers()) receiver.track.stop();
      call.pc.close();
    }
    this.render(null);
  }

  private receiveState = (state: CallSnapshot) => {
    if (this.disposed) return;
    if (!this.current) {
      if (state.status !== "incoming") return;
      this.current = this.make(state);
    }
    const call = this.current;
    if (call.view.id !== state.id) return;
    const waiting = state.status === "incoming" || state.status === "ringing";
    if (waiting && call.accepted) return;
    if (!waiting) call.accepted = true;
    const minimum = state.status === "connected" || state.status === "reconnecting" ? state.generation : 0;
    if (minimum && minimum < call.remoteGeneration && state.connectedAt) return;
    this.paint(call, state);
    if (state.status === "connected") {
      clearTimeout(call.timers.recoveryDeadline);
      call.timers.recoveryDeadline = undefined;
    }
    if (state.status === "connecting" || state.status === "connected" || state.status === "reconnecting") {
      this.updateMedia(call);
    }
    if (state.status === "connecting" && state.outgoing && !call.generation) this.offer(call, false);
  };

  private receiveFinished = ({ id, outcome }: { id: string; outcome: CallOutcome }) => {
    const call = this.current;
    if (call?.view.id !== id) return;
    this.release(call);
    if (outcome !== "ended" && outcome !== "cancelled") this.notice(callOutcomeText[outcome], outcome === "failed" ? "error" : "info");
  };

  private receiveDismiss = ({ id }: { id: string }) => {
    if (this.current?.view.id === id) this.release(this.current);
  };

  private disconnected = () => {
    const call = this.current;
    if (!call) return;
    if (call.view.status !== "incoming") this.paint(call, { status: "reconnecting", quality: null });
    clearTimeout(call.timers.offline);
    call.timers.offline = setTimeout(() => {
      if (!this.live(call) || this.socket.connected) return;
      this.release(call);
      this.notice("The signaling connection did not recover.", "error");
    }, 28000);
  };

  private reconnected = async () => {
    const call = this.current;
    try {
      if (this.endedWhileOffline) {
        const pending = this.endedWhileOffline;
        this.endedWhileOffline = undefined;
        try {
          await this.request("call:resume", { id: pending.id });
          await this.request("call:end", pending);
        } catch {
          // An unanswered or expired invitation may already have closed.
        }
      }
      // Local device permission can still be pending. There is no invitation to resume yet.
      if (call?.view.outgoing && !call.accepted && !call.inviting && call.view.generation === 0 &&
        !call.pc) return;
      const reply = await this.request("call:resume", {
        ...(call && call.view.status !== "incoming" && { id: call.view.id })
      });
      if (this.disposed) return;
      if (call) clearTimeout(call.timers.offline);
      if (reply.call) this.receiveState(reply.call);
      else if (call && this.live(call) && !call.inviting) {
        this.release(call);
        this.notice("The call is no longer available.");
      }
    } catch {
      if (call && this.live(call) && this.socket.connected) {
        this.release(call);
        this.notice("The call could not resume.", "error");
      }
    }
  };

  private async mediaConfig() {
    if (this.ice && this.ice.until > Date.now()) return this.ice.value;
    const result = await apiFetch<RTCConfiguration>("/calls/ice", { signal: AbortSignal.timeout(7500) });
    this.ice = { until: Date.now() + 45 * 60000, value: result };
    return this.ice.value;
  }

  private async prepare(call: Runtime, video: boolean) {
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
      throw Error("Calling requires a secure browser with microphone access.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: video && { width: { ideal: 640 }, height: { ideal: 360 } }
    });
    if (!this.live(call)) { stopStream(stream); return false; }
    call.microphone = stream.getAudioTracks()[0];
    call.camera = stream.getVideoTracks()[0];
    if (!call.microphone) throw Error("No usable microphone was found.");
    const ice = await this.mediaConfig();
    if (!this.live(call)) return false;
    const pc = new RTCPeerConnection(ice);
    call.pc = pc;
    if (call.view.outgoing) {
      pc.addTransceiver(call.microphone, { direction: "sendrecv" });
      pc.addTransceiver(call.camera ?? "video", { direction: "sendrecv" });
    }
    const remoteStream = new MediaStream();
    pc.ontrack = (event) => {
      if (!this.live(call)) return;
      remoteStream.addTrack(event.track);
      this.paint(call, { remoteStream });
    };
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !this.live(call) || !call.generation) return;
      const fragment = candidate.usernameFragment;
      if (fragment && !pc.localDescription?.sdp.includes("a=ice-ufrag:" + fragment)) return;
      const entry = { generation: call.generation, candidate: candidate.toJSON() };
      if (call.announcedGeneration === call.generation) this.sendCandidate(call, entry);
      else if (call.localIce.length < 100) call.localIce.push(entry);
    };
    const changed = () => this.connectionChanged(call);
    pc.onconnectionstatechange = changed;
    pc.oniceconnectionstatechange = changed;
    call.timers.stats = setInterval(() => void this.measure(call), 3500);
    this.preview(call);
    return true;
  }

  private async measure(call: Runtime) {
    if (!this.live(call) || call.view.status !== "connected" || !call.pc) return;
    try {
      const stats = await call.pc.getStats();
      let selected: RTCStats | undefined;
      stats.forEach((entry) => {
        if (entry.type === "transport" && entry.selectedCandidatePairId) selected = stats.get(entry.selectedCandidatePairId);
      });
      if (!selected) return;
      const pair = selected as RTCStats & { currentRoundTripTime?: number; localCandidateId: string; remoteCandidateId: string };
      const relay = [pair.localCandidateId, pair.remoteCandidateId].some((id) => stats.get(id)?.candidateType === "relay");
      const roundTripMs = pair.currentRoundTripTime == null ? null : Math.round(pair.currentRoundTripTime * 1000);
      this.paint(call, { quality: { roundTripMs, relay } });
    } catch {}
  }

  private connectionChanged(call: Runtime) {
    const pc = call.pc;
    if (!pc || !this.live(call)) return;
    if (pc.connectionState === "connected" && !["failed", "disconnected"].includes(pc.iceConnectionState)) {
      clearTimeout(call.timers.recovery);
      call.timers.recovery = undefined;
      this.reportConnection(call);
    } else if (["failed", "disconnected"].includes(pc.connectionState) || ["failed", "disconnected"].includes(pc.iceConnectionState)) {
      if (this.socket.connected) this.recover(call);
      this.paint(call, { status: "reconnecting", quality: null });
    }
  }

  private reportConnection(call: Runtime) {
    if (!this.socket.connected || !call.generation || call.view.status === "incoming" ||
      call.remoteGeneration !== call.generation || call.announcedGeneration !== call.generation ||
      call.connectedGeneration === call.generation) return;
    call.connectedGeneration = call.generation;
    void this.request("call:signal", { id: call.view.id, kind: "connected", generation: call.generation }).catch(() => {
      if (this.live(call) && this.socket.connected) call.connectedGeneration = 0;
    });
  }

  private recover(call: Runtime) {
    if (!this.live(call) || call.timers.recovery) return;
    call.timers.recoveryDeadline ??= setTimeout(() => {
      if (!this.live(call)) return;
      const id = call.view.id;
      this.release(call);
      this.notice("The media connection did not recover.", "error");
      void this.request("call:end", { id, reason: "failed" }).catch(() => {});
    }, 28000);
    call.timers.recovery = setTimeout(() => {
      call.timers.recovery = undefined;
      if (!this.live(call) || !this.socket.connected) return;
      const pc = call.pc;
      if (pc?.connectionState === "connected" && !["failed", "disconnected"].includes(pc.iceConnectionState)) return;
      if (call.view.outgoing) this.offer(call, true);
      else void this.request("call:signal", { id: call.view.id, kind: "restart" }).catch(() => {});
    }, 1400);
  }

  private order(call: Runtime, action: () => Promise<void>) {
    call.signaling = call.signaling.then(async () => {
      if (this.live(call)) await action();
    }).catch(() => {
      if (this.live(call) && this.socket.connected) this.recover(call);
    });
  }

  private receiveRestart = ({ id }: { id: string }) => {
    const call = this.current;
    if (call?.view.id === id && call.view.outgoing) this.offer(call, true);
  };

  private offer(call: Runtime, restart: boolean) {
    if (call.offerQueued || !call.pc) return;
    call.offerQueued = true;
    this.order(call, async () => {
      try {
        const pc = call.pc!;
        if (!this.socket.connected || (!restart && call.generation > 0)) return;
        if (pc.signalingState === "have-local-offer") await pc.setLocalDescription({ type: "rollback" });
        if (!this.live(call)) return;
        const generation = Math.max(call.view.generation, call.generation) + 1;
        if (restart) {
          this.paint(call, { status: "reconnecting", quality: null });
          const ice = await this.mediaConfig();
          if (!this.live(call)) return;
          pc.setConfiguration({ ...pc.getConfiguration(), ...ice });
        }
        await this.describe(call, "offer", generation, await pc.createOffer(restart ? { iceRestart: true } : {}));
      } finally {
        call.offerQueued = false;
      }
    });
  }

  private sendCandidate(call: Runtime, entry: Candidate) {
    if (this.live(call) && this.socket.connected) {
      this.socket.emit("call:signal", { device: this.device, id: call.view.id, kind: "candidate", ...entry });
    }
  }

  private async describe(call: Runtime, kind: "offer" | "answer", generation: number, description: RTCSessionDescriptionInit) {
    if (!this.live(call) || !call.pc) return;
    const previous = call.generation;
    call.generation = generation;
    call.announcedGeneration = 0;
    call.localIce = [];
    await call.pc.setLocalDescription(description);
    if (!this.live(call)) return;
    try {
      await this.request("call:signal", { id: call.view.id, kind, generation, sdp: call.pc.localDescription!.sdp });
    } catch (cause) {
      if (kind === "offer") call.generation = previous;
      throw cause;
    }
    if (!this.live(call)) return;
    call.announcedGeneration = generation;
    for (const candidate of call.localIce.splice(0)) this.sendCandidate(call, candidate);
    this.connectionChanged(call);
  }

  private receiveSignal = (signal: Signal) => {
    const call = this.current;
    if (call?.view.id !== signal.id || !call.pc) return;
    this.order(call, async () => {
      const pc = call.pc!;
      if (signal.generation < call.generation) return;
      if (signal.kind === "candidate") {
        if (call.remoteGeneration === signal.generation) await pc.addIceCandidate(signal.candidate).catch(() => {});
        else if (call.remoteIce.length < 120) call.remoteIce.push(signal);
        return;
      }
      if (signal.kind === "offer" && (call.view.outgoing || signal.generation <= call.remoteGeneration)) return;
      if (signal.kind === "answer" && (!call.view.outgoing || signal.generation !== call.generation ||
        pc.signalingState !== "have-local-offer")) return;
      if (signal.kind === "offer" && signal.generation > 1) {
        const ice = await this.mediaConfig();
        if (!this.live(call)) return;
        pc.setConfiguration({ ...pc.getConfiguration(), ...ice });
      }
      await pc.setRemoteDescription({ type: signal.kind, sdp: signal.sdp });
      if (!this.live(call)) return;
      call.remoteGeneration = signal.generation;
      const candidates = call.remoteIce.filter((candidate) => candidate.generation === signal.generation);
      call.remoteIce = call.remoteIce.filter((candidate) => candidate.generation > signal.generation);
      for (const candidate of candidates) await pc.addIceCandidate(candidate.candidate).catch(() => {});
      if (!this.live(call)) return;
      if (signal.kind === "offer") {
        const transceivers = pc.getTransceivers();
        for (const transceiver of transceivers) transceiver.direction = "sendrecv";
        await this.sender(call, "audio")?.replaceTrack(call.microphone ?? null);
        await this.sender(call, "video")?.replaceTrack(call.display ?? call.processed?.track ?? call.camera ?? null);
        await this.describe(call, "answer", signal.generation, await pc.createAnswer());
      } else this.connectionChanged(call);
    });
  };

  private sender(call: Runtime, kind: "audio" | "video") {
    return call.pc?.getTransceivers().find(({ receiver }) => receiver.track.kind === kind)?.sender;
  }

  private preview(call: Runtime) {
    const tracks = [call.microphone, call.display ?? call.processed?.track ?? call.camera].filter((track): track is MediaStreamTrack => !!track);
    this.paint(call, { localStream: new MediaStream(tracks), camera: !!call.camera, sharing: !!call.display });
    this.updateMedia(call);
  }

  private updateMedia(call: Runtime) {
    if (!this.socket.connected || !["connecting", "connected", "reconnecting"].includes(call.view.status)) return;
    const video = call.view.camera || call.view.sharing;
    const sharing = call.view.sharing;
    const media = video + ":" + sharing;
    if (this.mediaSent.get(call) === media) return;
    this.mediaSent.set(call, media);
    void this.request("call:signal", { id: call.view.id, kind: "media", video, sharing })
      .catch(() => { if (this.mediaSent.get(call) === media) this.mediaSent.delete(call); });
  }

  private readonly mediaSent = new WeakMap<Runtime, string>();

  async start(chatId: number, peerId: number, mode: CallMode) {
    if (this.current || this.disposed) return;
    if (!this.socket.connected) { this.notice("Connect to Chatty before placing a call.", "error"); return; }
    const call = this.make({
      id: crypto.randomUUID(), chatId, mode, outgoing: true, peerId, status: "outgoing",
      startedAt: Date.now(), connectedAt: null, generation: 0, peerVideo: false, peerSharing: false
    });
    this.current = call;
    this.paint(call, { busy: true });
    try {
      if (!await this.prepare(call, mode === "video")) return;
      call.inviting = true;
      const result = await this.request("call:start", { id: call.view.id, chatId, mode });
      call.inviting = false;
      if (!this.live(call)) {
        void this.request("call:end", { id: call.view.id, reason: "cancelled" }).catch(() => {});
        return;
      }
      if (result.call && call.view.status === "outgoing") this.receiveState(result.call);
      this.paint(call, { busy: false });
    } catch (error) {
      if (!this.live(call)) return;
      this.release(call);
      this.notice(failureText(error, mode === "video"), "error");
      if (error instanceof Error && "code" in error && error.code === "CALL_BUSY") void this.reconnected();
    }
  }

  async accept(voiceOnly = false) {
    const call = this.current;
    if (!call || call.view.status !== "incoming" || call.view.busy) return;
    this.paint(call, { busy: true, error: "" });
    try {
      if (!await this.prepare(call, !voiceOnly && call.view.mode === "video")) return;
      const result = await this.request("call:accept", { id: call.view.id });
      if (result.call && this.live(call) && call.view.status === "incoming") this.receiveState(result.call);
      this.paint(call, { busy: false });
    } catch (error) {
      if (!this.live(call)) return;
      if (call.view.status !== "incoming") {
        this.paint(call, { busy: false });
        return;
      }
      const old = call.view;
      this.release(call);
      if (this.disposed) return;
      this.current = this.make(old);
      this.paint(this.current, { error: failureText(error, !voiceOnly && call.view.mode === "video") });
    }
  }

  end() {
    const call = this.current;
    if (!call) return;
    const status = call.view.status;
    const reason = status === "incoming" ? "declined" : status === "outgoing" || status === "ringing" ? "cancelled" : "ended";
    this.release(call);
    if (status === "outgoing" && !call.inviting) return;
    if (!this.socket.connected) {
      this.endedWhileOffline = { id: call.view.id, reason };
      return;
    }
    void this.request("call:end", { id: call.view.id, reason }).catch(() => {});
  }

  mute() {
    const call = this.current;
    if (!call?.microphone) return;
    call.microphone.enabled = call.view.muted;
    this.paint(call, { muted: !call.view.muted });
  }

  async chooseDevice(kind: "audioinput" | "videoinput", deviceId: string) {
    const call = this.current;
    if (!call || call.view.busy) return;
    if (kind === "videoinput") {
      call.cameraId = deviceId;
      if (!call.camera || call.display) return;
    } else call.micId = deviceId;
    await this.input(call, kind === "audioinput" ? "audio" : "video", deviceId);
  }

  private async input(call: Runtime, kind: "audio" | "video", deviceId?: string) {
    this.paint(call, { busy: true, error: "" });
    let track: MediaStreamTrack | undefined;
    try {
      const device = deviceId ? { exact: deviceId } : undefined;
      const stream = await navigator.mediaDevices.getUserMedia(kind === "audio"
        ? { audio: { deviceId: device, echoCancellation: true, noiseSuppression: call.view.noiseSuppression } }
        : { video: { deviceId: device, width: { ideal: 640 }, height: { ideal: 360 } } });
      track = stream.getTracks()[0];
      if (!track || !this.live(call)) return;
      if (kind === "audio") track.enabled = !call.view.muted;
      const sender = this.sender(call, kind);
      if (!sender) return;
      await sender.replaceTrack(track);
      if (!this.live(call)) return;
      const field = kind === "audio" ? "microphone" : "camera";
      if (field === "camera") this.clearEffect(call);
      call[field]?.stop();
      call[field] = track;
      track = undefined;
      this.preview(call);
    } catch (error) {
      this.paint(call, { error: failureText(error, kind === "video") });
    } finally {
      track?.stop();
      this.paint(call, { busy: false });
    }
  }

  private clearEffect(call: Runtime) {
    call.processed?.close();
    call.processed = undefined;
    this.paint(call, { effect: "off" });
  }

  async applyEffect(effect: VideoEffect) {
    const call = this.current;
    if (!call?.camera || call.display || call.view.busy || call.view.effect === effect) return;
    const camera = call.camera;
    const sender = this.sender(call, "video");
    if (!sender) return;
    this.paint(call, { busy: true, error: "" });
    let processed: ProcessedCamera | undefined;
    try {
      if (effect !== "off") {
        const { processCamera } = await import("@/lib/camera-effects");
        processed = await processCamera(camera, effect, () => {
          if (this.live(call) && processed && call.processed === processed) void this.applyEffect("off");
        });
      }
      if (!this.live(call)) return;
      await sender.replaceTrack(processed?.track ?? camera);
      if (!this.live(call)) return;
      call.processed?.close();
      call.processed = processed;
      this.paint(call, { effect });
      this.preview(call);
    } catch (cause) {
      this.paint(call, { error: cause instanceof Error ? cause.message : "The camera effect could not start." });
    } finally {
      if (call.processed !== processed) processed?.close();
      this.paint(call, { busy: false });
    }
  }

  async setNoiseSuppression(enabled: boolean) {
    const call = this.current;
    if (!call?.microphone || call.view.busy) return;
    try {
      await call.microphone.applyConstraints({ echoCancellation: true, noiseSuppression: enabled });
      this.paint(call, { noiseSuppression: enabled });
    } catch { this.paint(call, { error: "This microphone does not support changing noise suppression." }); }
  }

  async toggleCamera() {
    const call = this.current;
    if (!call || call.view.busy || call.display || !this.sender(call, "video")) return;
    if (!call.camera) {
      await this.input(call, "video", call.cameraId);
      return;
    }
    this.paint(call, { busy: true, error: "" });
    try {
      await this.sender(call, "video")?.replaceTrack(null);
      this.clearEffect(call);
      call.camera?.stop();
      call.camera = undefined;
      this.preview(call);
    } catch {
      this.paint(call, { error: "The camera could not be switched off." });
    } finally {
      this.paint(call, { busy: false });
    }
  }

  private async stopShare(call: Runtime) {
    const display = call.display;
    if (!display) return;
    call.display = undefined;
    display.onended = null;
    display.stop();
    try {
      await this.sender(call, "video")?.replaceTrack(call.processed?.track ?? call.camera ?? null);
    } catch {
      this.clearEffect(call);
      call.camera?.stop();
      call.camera = undefined;
      this.paint(call, { error: "Screen sharing stopped. Turn the camera on again to restore video." });
    }
    if (this.live(call)) this.preview(call);
  }

  async share() {
    const call = this.current;
    if (!call || call.view.busy || !this.sender(call, "video")) return;
    this.paint(call, { busy: true, error: "" });
    let stream: MediaStream | undefined;
    try {
      if (call.display) await this.stopShare(call);
      else {
        if (!navigator.mediaDevices?.getDisplayMedia) throw Error("Screen sharing is unavailable in this browser.");
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        const track = stream.getVideoTracks()[0];
        if (!track || !this.live(call)) return;
        await this.sender(call, "video")?.replaceTrack(track);
        if (!this.live(call)) return;
        call.display = track;
        stream = undefined;
        track.onended = () => { if (this.live(call)) void this.stopShare(call); };
        this.preview(call);
      }
    } catch (error) {
      this.paint(call, { error: error instanceof DOMException && error.name === "NotAllowedError"
        ? "Screen sharing was cancelled or permission was denied." : "Screen sharing could not start." });
    } finally {
      stopStream(stream);
      this.paint(call, { busy: false });
    }
  }

  dispose() {
    if (this.current) this.end();
    this.disposed = true;
    this.socket.off("call:state", this.receiveState);
    this.socket.off("call:signal", this.receiveSignal);
    this.socket.off("call:restart", this.receiveRestart);
    this.socket.off("call:finished", this.receiveFinished);
    this.socket.off("call:dismiss", this.receiveDismiss);
    this.socket.off("disconnect", this.disconnected);
    this.socket.off("connect", this.reconnected);
  }
}
