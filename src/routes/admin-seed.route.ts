import express from "express";
import { UserRole } from "@prisma/client";
import AdminSeedCtrl from "../controllers/admin-seed.controller";
import { authenticate, requireRoles } from "../middleware/auth.middleware";
import { upload } from "../middleware/upload.middleware";

const router = express.Router();

// Writes demo data into live rooms — admins only (DEVELOPER passes requireRoles too).
router.use(authenticate, requireRoles([UserRole.ADMIN]));

router.get("/rooms", AdminSeedCtrl.findRooms);
router.post(
  "/room-chat",
  upload.array("voices", 20),
  AdminSeedCtrl.seedRoomChat,
);

export default router;
