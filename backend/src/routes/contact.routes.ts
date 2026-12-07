import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { emitToUser } from "../socket/realtime.js";
import { changeContact, listContacts, setCloseFriend } from "../services/contacts.js";
import { rateLimit } from "../utils/rate-limit.js";
import { pathId } from "../utils/request-input.js";

const actor = (req: Express.Request) => String(req.user!.userId);
const changeLimit = rateLimit(30, 60_000, actor);
export const contactRouter = Router();
contactRouter.use(requireAuth);

contactRouter.get("/", rateLimit(60, 60_000, actor), async (req, res) => {
  const before = z.string().max(21).optional().parse(req.query.before);
  res.json(await listContacts(req.user!.userId, before));
});

contactRouter.patch("/:userId/close", changeLimit, async (req, res) => {
  const { close } = z.strictObject({ close: z.boolean() }).parse(req.body);
  await setCloseFriend(req.user!.userId, pathId.parse(req.params.userId), close);
  emitToUser(req.user!.userId, "contacts:changed", {});
  res.status(204).end();
});

contactRouter.post("/:userId", changeLimit, rateLimit(20, 60 * 60_000, actor), async (req, res) => {
  const userId = req.user!.userId;
  const otherId = pathId.parse(req.params.userId);
  const state = await changeContact(userId, otherId, "request");
  emitToUser(otherId, "contacts:changed", {});
  emitToUser(userId, "contacts:changed", {});
  res.status(202).json({ state });
});

contactRouter.patch("/:userId", changeLimit, async (req, res) => {
  const userId = req.user!.userId;
  const otherId = pathId.parse(req.params.userId);
  const { action } = z.strictObject({ action: z.enum(["accept", "decline"]) }).parse(req.body);
  const state = await changeContact(userId, otherId, action);
  emitToUser(otherId, "contacts:changed", {});
  emitToUser(userId, "contacts:changed", {});
  res.json({ state });
});

contactRouter.delete("/:userId", changeLimit, async (req, res) => {
  const userId = req.user!.userId;
  const otherId = pathId.parse(req.params.userId);
  await changeContact(userId, otherId, "remove");
  emitToUser(otherId, "contacts:changed", {});
  emitToUser(userId, "contacts:changed", {});
  res.status(204).end();
});
