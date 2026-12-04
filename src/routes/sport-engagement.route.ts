import express from "express";
import rateLimit from "express-rate-limit";
import { authenticate } from "../middleware/auth.middleware";
import SportEngagementCtrl from "../controllers/sport-engagement.controller";

const router = express.Router();
const engagementLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  keyGenerator: (req) => req.user.id,
  standardHeaders: true,
  legacyHeaders: false,
});

// Keep authentication on each matched route so mounting this router does not
// authenticate unrelated fixture/chat requests twice.
router.get("/following", authenticate, SportEngagementCtrl.follows);
router.put(
  "/teams/:teamId/follow",
  authenticate,
  engagementLimit,
  SportEngagementCtrl.follow,
);
router.delete(
  "/teams/:teamId/follow",
  authenticate,
  engagementLimit,
  SportEngagementCtrl.unfollow,
);
router.get(
  "/fixtures/:eventId/engagement",
  authenticate,
  SportEngagementCtrl.summary,
);
router.put(
  "/fixtures/:eventId/prediction",
  authenticate,
  engagementLimit,
  SportEngagementCtrl.vote,
);
router.put(
  "/fixtures/:eventId/reminder",
  authenticate,
  engagementLimit,
  SportEngagementCtrl.remind,
);
router.delete(
  "/fixtures/:eventId/reminder",
  authenticate,
  engagementLimit,
  SportEngagementCtrl.cancelReminder,
);

export default router;
