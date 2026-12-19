-- Circle rooms become an Instagram-style feed: every top-level message is a
-- post, its replies are its comments. This adds photos on posts and shared
-- pins.
--
-- imageMessageId: a post's photo (Community Admins only, enforced in
-- RoomMessageSvc). pinnedAt / pinnedById: a message a Community Admin pinned
-- to the top of the room, seen by every member (max 5 per room, enforced in
-- RoomMessagePinSvc, not here).
--
-- Additive only: nullable columns, so older builds and existing rows are
-- untouched. IF NOT EXISTS keeps a re-run harmless.

-- AlterTable
ALTER TABLE "RoomMessage" ADD COLUMN IF NOT EXISTS "imageMessageId" TEXT;
ALTER TABLE "RoomMessage" ADD COLUMN IF NOT EXISTS "pinnedAt" TIMESTAMP(3);
ALTER TABLE "RoomMessage" ADD COLUMN IF NOT EXISTS "pinnedById" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RoomMessage_chummeSubCategoryId_pinnedAt_idx" ON "RoomMessage"("chummeSubCategoryId", "pinnedAt");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "RoomMessage" ADD CONSTRAINT "RoomMessage_imageMessageId_fkey" FOREIGN KEY ("imageMessageId") REFERENCES "File"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
