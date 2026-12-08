import type { Socket } from "socket.io-client";
import { apiFetch } from "@/lib/api";
import type { CallMode } from "@/lib/calling";
import type { ProcessedCamera, VideoEffect } from "@/lib/camera-effects";

export type GroupInvite = { id: string; chatId: number; mode: CallMode; openedBy: number };
type Participant = { userId: number; generation: number; available: boolean };
type Snapshot = GroupInvite & { startedAt: number; generation: number; participants: Participant[] };
type MediaSignal = { kind: "offer" | "answer"; sdp: string } | { kind: "candidate"; candidate: RTCIceCandidateInit };
type Signal = MediaSignal & { id: string; senderId: number; fromGeneration: number; targetGeneration: number };
type Peer = { pc: RTCPeerConnection; generation: number; candidates: RTCIceCandidateInit[]; work: Promise<void>; stream: MediaStream };
type Response = { ok: boolean; code?: string; messageText?: string; call?: Snapshot | GroupInvite | null };
export type GroupView = {
  call: Snapshot; local: MediaStream; peers: { userId: number; stream: MediaStream; status: RTCPeerConnectionState }[];
  muted: boolean; video: boolean; reconnecting: boolean; noiseSuppression: boolean; roundTripMs: number | null;
  effect: VideoEffect;
};

export class GroupCallSession {
  private readonly device = crypto.randomUUID();
  private call: Snapshot | null = null;
  private local: MediaStream | null = null;
  private peers = new Map<number, Peer>();
  private buffered: Signal[] = [];
  private ice: RTCConfiguration = {};
  private iceUntil = 0;
  private pending = false;
  private closed = false;
  private muted = false;
  private video = false;
  private noiseSuppression = true;
  private processing: ProcessedCamera | undefined;
  private effect: VideoEffect = "off";
  private effectChange = 0;
  private preview: MediaStream | null = null;
  private roundTripMs: number | null = null;
  private recovery?: ReturnType<typeof setTimeout>;
  private deferredLeave?: string;
  private statsTimer: ReturnType<typeof setInterval>;
  private qualityFailures = 0;

  constructor(private socket: Socket, private userId: number, private render: (view: GroupView | null) => void,
    private invitation: (invite: GroupInvite | null, removed?: string) => void, private notify: (message: string) => void) {
    socket.on("group-call:invite", this.onInvite);
    socket.on("group-call:dismiss", this.onDismiss);
    socket.on("group-call:state", this.onState);
    socket.on("group-call:signal", this.onSignal);
    socket.on("group-call:finished", this.onFinish);
    socket.on("connect", this.reconnect);
    socket.on("disconnect", this.disconnect);
    this.statsTimer = setInterval(() => void this.checkQuality(), 3500);
  }

  private onInvite = (input: GroupInvite) => { if (!this.call && !this.pending) this.invitation(input); };
  private onDismiss = ({ id }: { id: string }) => this.invitation(null, id);
  private onFinish = ({ id, reason }: { id: string; reason: string }) => {
    this.onDismiss({ id });
    if (this.call?.id !== id) return;
    this.reset();
    if (reason === "blocked" || reason === "access") this.notify("Your access to this group call ended.");
    if (reason === "connection") this.notify("The group call could not reconnect.");
  };

  private async request(action: string, data: object): Promise<Response> {
    if (this.closed || !this.socket.connected) throw Error("Calling is reconnecting. Try again in a moment.");
    const result: Response = await this.socket.timeout(6500).emitWithAck("group-call:" + action, { ...data, device: this.device });
    if (!result.ok) throw Object.assign(Error(result.messageText || "The group call action failed."), { code: result.code });
    return result;
  }

  private paint() {
    if (!this.call || !this.local) return;
    this.render({ call: this.call, local: this.preview ?? this.local, muted: this.muted, video: this.video, reconnecting: !this.socket.connected,
      noiseSuppression: this.noiseSuppression, roundTripMs: this.roundTripMs, effect: this.effect,
      peers: [...this.peers].map(([userId, { pc, stream }]) => ({ userId, stream, status: pc.connectionState })) });
  }

  private reset() {
    clearTimeout(this.recovery);
    this.call = null;
    this.effectChange++;
    this.processing?.close();
    this.processing = undefined;
    this.preview = null;
    this.effect = "off";
    this.local?.getTracks().forEach((track) => track.stop());
    this.local = null;
    for (const peer of this.peers.values()) peer.pc.close();
    this.peers.clear();
    this.buffered = [];
    this.roundTripMs = null;
    this.qualityFailures = 0;
    this.muted = false;
    this.video = false;
    this.noiseSuppression = true;
    this.render(null);
  }

  async lookup(chatId: number) {
    return (await this.request("lookup", { chatId })).call as GroupInvite | null;
  }

  async enter(chatId: number, mode: CallMode, existing?: GroupInvite) {
    if (this.pending || this.call || this.closed) return;
    this.pending = true;
    const expectedId = existing?.id ?? crypto.randomUUID();
    let acquired: MediaStream | undefined;
    let requested = false;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw Error("Group calling needs a secure connection and microphone access.");
      const config = this.iceUntil > Date.now() ? this.ice : await apiFetch<RTCConfiguration>(
        "/calls/ice", { signal: AbortSignal.timeout(7500) }).then((configuration) => {
          this.iceUntil = Date.now() + 45 * 60000;
          return configuration;
        });
      this.ice = config;
      acquired = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true }, video: mode === "video" ? { width: { ideal: 960 }, height: { ideal: 540 } } : false
      });
      if (this.closed) return;
      this.local = acquired;
      this.video = acquired.getVideoTracks().length > 0;
      requested = true;
      const response = await this.request(existing ? "join" : "start", { id: expectedId, chatId, mode });
      if (this.closed) return;
      if (!response.call) throw Error("The group call is unavailable.");
      this.invitation(null);
      this.onState(response.call as Snapshot);
    } catch (cause) {
      if (requested && !this.closed) void this.request("end", { id: expectedId }).catch(() => {});
      this.reset();
      if (!this.closed) this.notify(cause instanceof Error ? cause.message : "The group call could not start.");
    } finally {
      if (this.local !== acquired) acquired?.getTracks().forEach((track) => track.stop());
      this.pending = false;
    }
  }

  private onState = (next: Snapshot) => {
    if (!this.local || (this.call && this.call.id !== next.id)) return;
    if (this.call && next.generation < this.call.generation) return;
    if (!next.participants.some(({ userId }) => userId === this.userId)) return;
    const generationChanged = this.call?.generation !== next.generation;
    this.call = next;
    const available = new Map(next.participants.filter((participant) => participant.available && participant.userId !== this.userId)
      .map((participant) => [participant.userId, participant]));
    for (const [userId, peer] of this.peers) {
      if (!generationChanged && available.get(userId)?.generation === peer.generation) continue;
      peer.pc.close();
      this.peers.delete(userId);
    }
    for (const participant of available.values()) {
      if (!this.peers.has(participant.userId)) this.addPeer(next, participant);
    }
    const signals = this.buffered;
    this.buffered = [];
    for (const signal of signals) {
      if (signal.id === next.id) this.onSignal(signal);
    }
    this.paint();
  };

  private addPeer(call: Snapshot, participant: Participant) {
    const pc = new RTCPeerConnection(this.ice);
    const peer: Peer = { pc, generation: participant.generation, candidates: [], work: Promise.resolve(), stream: new MediaStream() };
    this.peers.set(participant.userId, peer);
    const offerer = this.userId < participant.userId;
    // Matching transceivers allow a voice-only participant to receive another camera.
    for (const kind of ["audio", "video"] as const) {
      const track = kind === "video" ? (this.processing?.track ?? this.local?.getVideoTracks()[0]) : this.local?.getAudioTracks()[0];
      pc.addTransceiver(track ?? kind, { direction: "sendrecv", streams: this.local ? [this.local] : [] });
    }
    pc.ontrack = ({ track }) => {
      if (this.peers.get(participant.userId) !== peer) return;
      peer.stream.addTrack(track);
      this.paint();
    };
    pc.onicecandidate = ({ candidate }) => {
      if (candidate?.candidate) void this.send(participant.userId, peer, { kind: "candidate", candidate: candidate.toJSON() }).catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (this.peers.get(participant.userId) === peer) this.paint();
    };
    if (offerer) this.queue(participant.userId, peer, async () => {
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.localDescription?.sdp) await this.send(participant.userId, peer, { kind: "offer", sdp: pc.localDescription.sdp });
    });
  }

  private async send(targetId: number, peer: Peer, signal: MediaSignal) {
    const call = this.call;
    if (!call || this.peers.get(targetId) !== peer || !this.socket.connected) return;
    await this.request("signal", { ...signal, id: call.id, fromGeneration: call.generation, targetId, targetGeneration: peer.generation });
  }

  private queue(id: number, peer: Peer, receive: () => Promise<void>) {
    peer.work = peer.work.then(async () => {
      if (this.peers.get(id) === peer && peer.pc.signalingState !== "closed") await receive();
    }).catch(() => {});
  }

  private onSignal = (signal: Signal) => {
    const call = this.call;
    if (call && (signal.id !== call.id || signal.targetGeneration < call.generation)) return;
    const peer = this.peers.get(signal.senderId);
    if (!call || !peer || signal.targetGeneration > call.generation || signal.fromGeneration > peer.generation) {
      if (this.local && this.buffered.length < 100) this.buffered.push(signal);
      return;
    }
    if (peer.generation !== signal.fromGeneration) return;
    const pc = peer.pc;
    this.queue(signal.senderId, peer, async () => {
      if (signal.kind === "candidate") {
        if (pc.remoteDescription) await pc.addIceCandidate(signal.candidate);
        else if (peer.candidates.length < 100) peer.candidates.push(signal.candidate);
        return;
      }
      const initiates = this.userId < signal.senderId;
      if ((signal.kind === "offer" && initiates) || (signal.kind === "answer" && !initiates)) return;
      await pc.setRemoteDescription({ type: signal.kind, sdp: signal.sdp });
      for (const candidate of peer.candidates.splice(0)) await pc.addIceCandidate(candidate).catch(() => {});
      if (signal.kind === "offer") {
        await pc.setLocalDescription(await pc.createAnswer());
        if (pc.localDescription?.sdp) await this.send(signal.senderId, peer, { kind: "answer", sdp: pc.localDescription.sdp });
      }
    });
  };

  private disconnect = () => {
    if (!this.call) return;
    this.paint();
    clearTimeout(this.recovery);
    this.recovery = setTimeout(() => { if (this.call) { this.reset(); this.notify("The group call could not reconnect."); } }, 25000);
  };

  private reconnect = async () => {
    if (this.deferredLeave) {
      const id = this.deferredLeave;
      this.deferredLeave = undefined;
      try { await this.request("resume", { id }); await this.request("end", { id }); } catch {}
    }
    const id = this.call?.id;
    if (!id) return;
    try {
      const result = await this.request("resume", { id });
      if (this.call?.id !== id) return;
      clearTimeout(this.recovery);
      if (result.call) this.onState(result.call as Snapshot);
    } catch {
      if (this.call?.id === id) this.reset();
    }
  };

  async decline(id: string) {
    this.onDismiss({ id });
    try { await this.request("end", { id }); } catch {}
  }

  end() {
    const id = this.call?.id;
    if (!id) return;
    this.reset();
    if (this.socket.connected) void this.request("end", { id }).catch(() => {});
    else this.deferredLeave = id;
  }

  mute() {
    this.muted = !this.muted;
    this.local?.getAudioTracks().forEach((track) => { track.enabled = !this.muted; });
    this.paint();
  }

  camera() {
    if (!this.local?.getVideoTracks().length) return;
    this.video = !this.video;
    this.local.getVideoTracks().forEach((track) => { track.enabled = this.video; });
    if (this.processing) this.processing.track.enabled = this.video;
    this.paint();
  }

  async applyEffect(effect: VideoEffect) {
    const webcam = this.local?.getVideoTracks()[0];
    if (!webcam || this.effect === effect) return;
    const revision = ++this.effectChange;
    let processed: ProcessedCamera | undefined;
    try {
      if (effect !== "off") {
        const { processCamera } = await import("@/lib/camera-effects");
        processed = await processCamera(webcam, effect, () => {
          if (processed && this.processing === processed) void this.applyEffect("off");
        });
      }
      if (revision !== this.effectChange || !this.local) return;
      const next = processed?.track ?? webcam;
      next.enabled = this.video;
      // Re-pick senders after awaited replacements to include peers who joined during initialization.
      const updated = new Set<RTCRtpSender>();
      let senders: RTCRtpSender[];
      do {
        senders = [...this.peers.values()].flatMap(({ pc }) => pc.getTransceivers()
          .filter(({ receiver, sender }) => receiver.track.kind === "video" && !updated.has(sender)).map(({ sender }) => sender));
        for (const sender of senders) {
          await sender.replaceTrack(next);
          updated.add(sender);
          if (revision !== this.effectChange) return;
        }
      } while (senders.length);
      this.processing?.close();
      this.processing = processed;
      this.effect = effect;
      this.preview = processed ? new MediaStream([...this.local.getAudioTracks(), processed.track]) : null;
      this.paint();
    } catch (cause) {
      if (revision === this.effectChange) {
        const previous = this.processing?.track ?? webcam;
        await Promise.allSettled([...this.peers.values()].flatMap(({ pc }) => pc.getTransceivers()
          .filter(({ receiver }) => receiver.track.kind === "video").map(({ sender }) => sender.replaceTrack(previous))));
        this.notify(cause instanceof Error ? cause.message : "The camera effect could not start.");
      }
    } finally {
      if (processed && this.processing !== processed) processed.close();
    }
  }

  async setNoiseSuppression(enabled: boolean) {
    const microphone = this.local?.getAudioTracks()[0];
    if (!microphone) return;
    try {
      await microphone.applyConstraints({ echoCancellation: true, noiseSuppression: enabled });
      if (this.local?.getAudioTracks()[0] === microphone) {
        this.noiseSuppression = enabled;
        this.paint();
      }
    } catch { this.notify("This microphone does not support changing noise suppression."); }
  }

  private async checkQuality() {
    if (!this.call || !this.socket.connected) return;
    const id = this.call.id;
    let highest: number | null = null;
    let failing = false;
    for (const peer of this.peers.values()) {
      if (peer.pc.connectionState === "failed") failing = true;
      try {
        (await peer.pc.getStats()).forEach((entry) => {
          if (entry.type === "candidate-pair" && entry.state === "succeeded" && entry.nominated &&
            typeof entry.currentRoundTripTime === "number") {
            highest = Math.max(highest ?? 0, Math.round(entry.currentRoundTripTime * 1000));
          }
        });
      } catch {}
    }
    if (id !== this.call?.id) return;
    this.roundTripMs = highest;
    if (failing) this.qualityFailures++;
    else this.qualityFailures = 0;
    if (this.qualityFailures === 2) {
      this.notify("A peer connection dropped. Reconnecting group media.");
      void this.request("restart", { id }).then((result) => {
        if (result.call && this.call?.id === id) this.onState(result.call as Snapshot);
      }).catch(() => {});
    }
    this.paint();
  }

  dispose() {
    this.end();
    this.closed = true;
    clearInterval(this.statsTimer);
    this.socket.off("group-call:invite", this.onInvite);
    this.socket.off("group-call:dismiss", this.onDismiss);
    this.socket.off("group-call:state", this.onState);
    this.socket.off("group-call:signal", this.onSignal);
    this.socket.off("group-call:finished", this.onFinish);
    this.socket.off("connect", this.reconnect);
    this.socket.off("disconnect", this.disconnect);
  }
}
