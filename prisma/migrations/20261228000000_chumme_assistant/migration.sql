-- Chumme, the AI assistant in Circle rooms (see CHUMME-ASSISTANT-PLAN.md).
--
-- assistantEnabled / assistantNote: a Community Admin can turn @chumme off in
-- their room and give it a short note that sets its tone.
-- AssistantReply: one row per question asked, for rate limits and debugging.
-- The answer itself is an ordinary RoomMessage by the Chumme assistant user,
-- which the API creates on first use (ChummeAssistantSvc.assistantUser).
--
-- Additive only: a defaulted column, a nullable column and a new table, so
-- older builds and existing rows are untouched. IF NOT EXISTS keeps a re-run
-- harmless on the shared staging database.

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "AssistantInputKind" AS ENUM ('TEXT', 'VOICE');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "AssistantReplyStatus" AS ENUM ('QUEUED', 'THINKING', 'DONE', 'FAILED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- AlterTable
ALTER TABLE "ChummeSubCategory" ADD COLUMN IF NOT EXISTS "assistantEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ChummeSubCategory" ADD COLUMN IF NOT EXISTS "assistantNote" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "AssistantReply" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "questionMessageId" TEXT NOT NULL,
    "replyMessageId" TEXT,
    "askedById" TEXT NOT NULL,
    "inputKind" "AssistantInputKind" NOT NULL DEFAULT 'TEXT',
    "question" TEXT NOT NULL,
    "status" "AssistantReplyStatus" NOT NULL DEFAULT 'QUEUED',
    "error" TEXT,
    "llmMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantReply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AssistantReply_roomId_createdAt_idx" ON "AssistantReply"("roomId", "createdAt");
CREATE INDEX IF NOT EXISTS "AssistantReply_askedById_createdAt_idx" ON "AssistantReply"("askedById", "createdAt");
CREATE INDEX IF NOT EXISTS "AssistantReply_questionMessageId_idx" ON "AssistantReply"("questionMessageId");
