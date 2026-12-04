import { Router } from "express";
import rateLimit from "express-rate-limit";
import { authenticate } from "../middleware/auth.middleware";
import SyntheticVoiceCtrl from "../controllers/synthetic-voice.controller";

const router = Router();
router.use(authenticate);
router.get("/voices", SyntheticVoiceCtrl.voices);
router.post(
  "/generate",
  rateLimit({
    windowMs: 60_000,
    limit: 10,
    keyGenerator: (req) => req.user.id,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Please wait before generating more voice comments." },
  }),
  SyntheticVoiceCtrl.generate,
);
export default router;
