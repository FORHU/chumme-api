import express from "express";
import rateLimit from "express-rate-limit";
import { authenticate } from "../middleware/auth.middleware";
import Ctrl from "../controllers/community-growth.controller";

const router = express.Router();
const publicLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
});
router.get("/join/:token", publicLimit, Ctrl.landing);
router.get("/tiktok/authorize", publicLimit, Ctrl.authorizeTikTok);
router.get("/tiktok/callback", publicLimit, Ctrl.callbackTikTok);
router.use(authenticate);
const mutationLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: (req) => req.user.id,
  standardHeaders: true,
  legacyHeaders: false,
});
router.get("/invites/:token", Ctrl.preview);
router.get("/clips", Ctrl.searchClips);
router.post("/clips/import", mutationLimit, Ctrl.importClip);
router.post("/tiktok/sync", mutationLimit, Ctrl.syncTikTok);
router.get("/circles/:id", Ctrl.home);
router.put("/circles/:id/settings", mutationLimit, Ctrl.settings);
router.post("/circles/:id/join", mutationLimit, Ctrl.join);
router.get("/circles/:id/invites", Ctrl.invites);
router.post("/circles/:id/invites", mutationLimit, Ctrl.invite);
router.delete("/circles/:id/invites/:inviteId", mutationLimit, Ctrl.revoke);
router.get("/circles/:id/requests", Ctrl.requests);
router.put("/circles/:id/requests/:requestId", mutationLimit, Ctrl.review);
router.post("/circles/:id/discussions", mutationLimit, Ctrl.createDiscussion);
router.put(
  "/circles/:id/discussions/:discussionId",
  mutationLimit,
  Ctrl.editDiscussion,
);
router.post(
  "/circles/:id/discussions/:discussionId/publish",
  mutationLimit,
  Ctrl.publish,
);
router.post(
  "/circles/:id/discussions/:discussionId/archive",
  mutationLimit,
  Ctrl.archive,
);
router.get("/circles/:id/discussions/:discussionId/thread", Ctrl.thread);
router.post(
  "/circles/:id/discussions/:discussionId/replies",
  mutationLimit,
  Ctrl.reply,
);
router.post("/circles/:id/events", mutationLimit, Ctrl.event);
router.delete("/circles/:id/events/:eventId", mutationLimit, Ctrl.cancelEvent);
router.put("/circles/:id/events/:eventId/rsvp", mutationLimit, Ctrl.rsvp);
router.get("/circles/:id/metrics", Ctrl.metrics);
router.post("/circles/:id/tiktok/start", mutationLimit, Ctrl.startTikTok);
export default router;
