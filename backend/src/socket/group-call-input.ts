import { z } from "zod";
import { callIdentity } from "./call-input.js";
import { entityId } from "../utils/request-input.js";

const epoch = z.number().int().min(1).max(1000);
const route = callIdentity.extend({ targetId: entityId, fromGeneration: epoch, targetGeneration: epoch });
export const groupSignal = z.discriminatedUnion("kind", [
  route.extend({ kind: z.literal("offer"), sdp: z.string().min(1).max(60000) }),
  route.extend({ kind: z.literal("answer"), sdp: z.string().min(1).max(60000) }),
  route.extend({ kind: z.literal("candidate"), candidate: z.object({
    candidate: z.string().min(1).max(4096), sdpMid: z.string().max(100).nullish(),
    sdpMLineIndex: z.number().int().min(0).max(65535).nullish(), usernameFragment: z.string().max(256).nullish()
  }) })
]);
export type GroupSignal = z.infer<typeof groupSignal>;
