import express from "express";
import engagementRouter from "./sport-engagement.route";
import SportCtrl from "../controllers/sport.controller";
import SportMessageCtrl from "../controllers/sport-message.controller";
import MessageTranslationCtrl from "../controllers/message-translation.controller";
import { authenticate } from "../middleware/auth.middleware";
import { translateRateLimit } from "../middleware/translate-rate-limit.middleware";

const router = express.Router();

router.use(engagementRouter);
router.use(authenticate);

// Named routes first — `/fixtures/:id` must not be shadowed by a wildcard.
router.get("/leagues", SportCtrl.getLeagues);
router.get("/leagues/:leagueId/teams", SportCtrl.getTeamsByLeague);

router.get("/fixtures", SportCtrl.getFixtures);
router.get("/fixtures/:id", SportCtrl.getFixtureById);

// Match-room chat. The room IS the fixture, so it needs no separate id and no
// provisioning — any ingested fixture is immediately chattable.
router.get("/fixtures/:eventId/messages", SportMessageCtrl.getMessages);
router.post("/fixtures/:eventId/messages", SportMessageCtrl.sendMessage);
router.delete("/messages/:messageId", SportMessageCtrl.deleteMessage);
router.post(
  "/messages/:messageId/translate",
  translateRateLimit,
  MessageTranslationCtrl.translateSportMessage,
);

export default router;
