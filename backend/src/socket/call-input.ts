import { z } from "zod";
import { entityId } from "../utils/request-input.js";

export const callMode = z.enum(["voice", "video"]);
export const callId = z.uuid().transform((value) => value.toLowerCase());
const device = z.uuid();
export const callIdentity = z.object({ id: callId, device });
export const callStart = callIdentity.extend({ chatId: entityId, mode: callMode });
export const callResume = z.object({ device, id: callId.optional() });
export const callFinish = callIdentity.extend({ reason: z.enum(["declined", "cancelled", "ended", "failed"]) });
const generation = z.number().int().min(1).max(100);
const candidate = z.object({
  candidate: z.string().min(1).max(4096),
  sdpMid: z.string().max(100).nullish(),
  sdpMLineIndex: z.number().int().min(0).max(65535).nullish(),
  usernameFragment: z.string().max(256).nullish()
});
export const callSignal = z.discriminatedUnion("kind", [
  callIdentity.extend({ kind: z.literal("offer"), generation, sdp: z.string().min(1).max(60000) }),
  callIdentity.extend({ kind: z.literal("answer"), generation, sdp: z.string().min(1).max(60000) }),
  callIdentity.extend({ kind: z.literal("candidate"), generation, candidate }),
  callIdentity.extend({ kind: z.literal("restart") }),
  callIdentity.extend({ kind: z.literal("connected"), generation }),
  callIdentity.extend({ kind: z.literal("media"), video: z.boolean(), sharing: z.boolean() })
]);
export type CallSignal = z.infer<typeof callSignal>;
