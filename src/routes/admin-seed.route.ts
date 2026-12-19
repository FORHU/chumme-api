import express from "express";
import { UserRole } from "@prisma/client";
import CommunitySeedCtrl from "../controllers/community-seed.controller";
import { authenticate, requireRoles } from "../middleware/auth.middleware";

const router = express.Router();

router.use(authenticate);
router.use(requireRoles([UserRole.ADMIN, UserRole.SUPER_ADMIN]));

// Adds demo data only; there is deliberately no edit, purge or raw query here.
router.get("/personas", CommunitySeedCtrl.getPersonas);
router.post("/community", CommunitySeedCtrl.seedCommunity);

export default router;
