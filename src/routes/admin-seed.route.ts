import express from "express";
import { UserRole } from "@prisma/client";
import AdminSeedCtrl from "../controllers/admin-seed.controller";
import CommunitySeedCtrl from "../controllers/community-seed.controller";
import { authenticate, requireRoles } from "../middleware/auth.middleware";
import { upload } from "../middleware/upload.middleware";

const router = express.Router();

// Adds demo data only; there is deliberately no edit, purge or raw query here.
// DEVELOPER passes requireRoles too.
router.use(authenticate);

// Writes demo chat into live rooms.
const roomAdmins = requireRoles([UserRole.ADMIN]);
router.get("/rooms", roomAdmins, AdminSeedCtrl.findRooms);
router.post(
  "/room-chat",
  roomAdmins,
  upload.array("voices", 20),
  AdminSeedCtrl.seedRoomChat,
);

const communityAdmins = requireRoles([UserRole.ADMIN, UserRole.SUPER_ADMIN]);
router.get("/personas", communityAdmins, CommunitySeedCtrl.getPersonas);
router.post("/community", communityAdmins, CommunitySeedCtrl.seedCommunity);

export default router;
