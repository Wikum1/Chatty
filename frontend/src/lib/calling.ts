import type { VideoEffect } from "./camera-effects";

export type CallMode = "voice" | "video";
export type CallStatus = "outgoing" | "incoming" | "ringing" | "connecting" | "connected" | "reconnecting";
export type CallOutcome = "missed" | "declined" | "cancelled" | "ended" | "failed" | "blocked" | "busy";

export type CallSnapshot = {
  id: string;
  chatId: number;
  mode: CallMode;
  outgoing: boolean;
  peerId: number;
  status: CallStatus;
  startedAt: number;
  connectedAt: number | null;
  generation: number;
  peerVideo: boolean;
  peerSharing: boolean;
};

export type CallQuality = { roundTripMs: number | null; relay: boolean };

export type CallingView = CallSnapshot & {
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  muted: boolean;
  camera: boolean;
  sharing: boolean;
  busy: boolean;
  error: string;
  quality: CallQuality | null;
  effect: VideoEffect;
  noiseSuppression: boolean;
};

export type CallHistoryEntry = {
  id: string;
  chatId: number;
  callerId: number;
  calleeId: number;
  mode: CallMode;
  outcome: CallOutcome;
  startedAt: string;
  connectedAt: string | null;
  endedAt: string;
  missedSeenAt: string | null;
  caller: { id: number; name: string; avatarUrl?: string | null };
  callee: { id: number; name: string; avatarUrl?: string | null };
};

export const callOutcomeText: Record<CallOutcome, string> = {
  missed: "Missed call",
  declined: "Call declined",
  cancelled: "Call cancelled",
  ended: "Call ended",
  failed: "Call could not connect",
  blocked: "Call ended because this contact is blocked",
  busy: "A participant is already on a call"
};
