-- Circle rooms get an Instagram-style Posts feed and shared pins.
--
-- isPost: a Community Admin's post (photo, video or text). Its comments are its
-- replies. imageMessageId: a post's photo. pinnedAt / pinnedById: a message the
-- admin pinned to the top of the room, seen by every member (max 5 per room,
-- enforced in RoomMessagePinSvc, not here).
--
-- Additive only: nullable columns and a false default, so older builds and
-- existing rows are untouched. IF NOT EXISTS keeps a re-run harmless.

-- AlterTable
ALTER TABLE "RoomMessage" ADD COLUMN IF NOT EXISTS "isPost" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "RoomMessage" ADD COLUMN IF NOT EXISTS "imageMessageId" TEXT;
ALTER TABLE "RoomMessage" ADD COLUMN IF NOT EXISTS "pinnedAt" TIMESTAMP(3);
ALTER TABLE "RoomMessage" ADD COLUMN IF NOT EXISTS "pinnedById" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RoomMessage_chummeSubCategoryId_isPost_createdAt_idx" ON "RoomMessage"("chummeSubCategoryId", "isPost", "createdAt");
CREATE INDEX IF NOT EXISTS "RoomMessage_chummeSubCategoryId_pinnedAt_idx" ON "RoomMessage"("chummeSubCategoryId", "pinnedAt");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "RoomMessage" ADD CONSTRAINT "RoomMessage_imageMessageId_fkey" FOREIGN KEY ("imageMessageId") REFERENCES "File"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
