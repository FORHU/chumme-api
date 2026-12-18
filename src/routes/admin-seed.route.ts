import express from "express";
import multer from "multer";
import path from "path";
import { UserRole } from "@prisma/client";
import AdminSeedCtrl from "../controllers/admin-seed.controller";
import { authenticate, requireRoles } from "../middleware/auth.middleware";

const router = express.Router();

/**
 * Seed uploads are judged by extension, not by the declared mimetype: curl
 * sends `.mp3` and `.json` as application/octet-stream unless told otherwise,
 * which the shared upload middleware rejects.
 */
const SEED_UPLOAD_EXTENSIONS = new Set([
  ".mp3",
  ".m4a",
  ".aac",
  ".wav",
  ".ogg",
  ".json",
]);
const seedUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 40 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (SEED_UPLOAD_EXTENSIONS.has(ext)) cb(null, true);
    else cb(new Error(`File type ${ext || file.mimetype} not allowed`));
  },
});

// Writes demo data into live rooms — admins only (DEVELOPER passes requireRoles too).
router.use(authenticate, requireRoles([UserRole.ADMIN]));

router.get("/rooms", AdminSeedCtrl.findRooms);
router.get("/voices", AdminSeedCtrl.listSeededVoices);
router.post(
  "/room-chat",
  seedUpload.array("voices", 20),
  AdminSeedCtrl.seedRoomChat,
);
router.post(
  "/blackpink-broome",
  seedUpload.array("voices", 40),
  AdminSeedCtrl.seedBlackpinkBroome,
);

export default router;
