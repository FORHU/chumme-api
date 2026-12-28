import express from "express";
import { authenticate } from "../middleware/auth.middleware";
import RoomMessageCtrl from "../controllers/room-message.controller";
import MessageTranslationCtrl from "../controllers/message-translation.controller";
import { translateRateLimit } from "../middleware/translate-rate-limit.middleware";

const router = express.Router();
router.use(authenticate);

router.post("/", RoomMessageCtrl.sendMessage);
router.post(
  "/:messageId/translate",
  translateRateLimit,
  MessageTranslationCtrl.translateCircleMessage,
);
router.get(
  "/:chummeSubCategoryId/media-limits",
  RoomMessageCtrl.getMediaLimits,
);
router.get("/:chummeSubCategoryId/pins", RoomMessageCtrl.getPinnedMessages);
router.get(
  "/:chummeSubCategoryId/assistant",
  RoomMessageCtrl.getAssistantSettings,
);
router.patch(
  "/:chummeSubCategoryId/assistant",
  RoomMessageCtrl.updateAssistantSettings,
);
router.get("/:chummeSubCategoryId", RoomMessageCtrl.getRoomMessages);
router.delete("/:id", RoomMessageCtrl.removeMessage);

export default router;
