-- CreateEnum
CREATE TYPE "CircleJoinStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ClipDiscussionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- AlterTable
ALTER TABLE "ChummeCategory" ADD COLUMN     "communityRules" TEXT,
ADD COLUMN     "membershipApproval" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "membershipQuestions" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "membershipRequired" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sourceCommunityUrl" TEXT;

-- CreateTable
CREATE TABLE "CircleInvite" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "maxUses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CircleInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CircleInviteVisit" (
    "inviteId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),

    CONSTRAINT "CircleInviteVisit_pkey" PRIMARY KEY ("inviteId","userId")
);

-- CreateTable
CREATE TABLE "CircleJoinRequest" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "inviteId" TEXT,
    "answers" JSONB NOT NULL,
    "status" "CircleJoinStatus" NOT NULL DEFAULT 'PENDING',
    "acceptedRulesAt" TIMESTAMP(3) NOT NULL,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CircleJoinRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClipDiscussion" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "sourcePlatform" "SocialPlatform" NOT NULL,
    "sourceVideoId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "participationGoal" INTEGER NOT NULL DEFAULT 10,
    "hostIntroFileId" TEXT,
    "rootMessageId" TEXT,
    "status" "ClipDiscussionStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClipDiscussion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CircleEvent" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "agenda" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER NOT NULL DEFAULT 30,
    "timeZone" TEXT NOT NULL DEFAULT 'UTC',
    "weekly" BOOLEAN NOT NULL DEFAULT false,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CircleEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CircleEventRsvp" (
    "eventId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "occurrenceAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CircleEventRsvp_pkey" PRIMARY KEY ("eventId","userId","occurrenceAt")
);

-- CreateIndex
CREATE UNIQUE INDEX "CircleInvite_tokenHash_key" ON "CircleInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "CircleInvite_categoryId_createdAt_idx" ON "CircleInvite"("categoryId", "createdAt");

-- CreateIndex
CREATE INDEX "CircleJoinRequest_categoryId_status_createdAt_idx" ON "CircleJoinRequest"("categoryId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CircleJoinRequest_categoryId_userId_key" ON "CircleJoinRequest"("categoryId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ClipDiscussion_rootMessageId_key" ON "ClipDiscussion"("rootMessageId");

-- CreateIndex
CREATE INDEX "ClipDiscussion_categoryId_status_publishedAt_idx" ON "ClipDiscussion"("categoryId", "status", "publishedAt");

-- CreateIndex
CREATE INDEX "ClipDiscussion_sourcePlatform_sourceVideoId_idx" ON "ClipDiscussion"("sourcePlatform", "sourceVideoId");

-- CreateIndex
CREATE INDEX "CircleEvent_categoryId_startsAt_idx" ON "CircleEvent"("categoryId", "startsAt");

-- CreateIndex
CREATE INDEX "RoomMessage_parentMessageId_createdAt_idx" ON "RoomMessage"("parentMessageId", "createdAt");

-- AddForeignKey
ALTER TABLE "CircleInvite" ADD CONSTRAINT "CircleInvite_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ChummeCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleInvite" ADD CONSTRAINT "CircleInvite_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleInviteVisit" ADD CONSTRAINT "CircleInviteVisit_inviteId_fkey" FOREIGN KEY ("inviteId") REFERENCES "CircleInvite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleInviteVisit" ADD CONSTRAINT "CircleInviteVisit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleJoinRequest" ADD CONSTRAINT "CircleJoinRequest_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ChummeCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleJoinRequest" ADD CONSTRAINT "CircleJoinRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleJoinRequest" ADD CONSTRAINT "CircleJoinRequest_inviteId_fkey" FOREIGN KEY ("inviteId") REFERENCES "CircleInvite"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipDiscussion" ADD CONSTRAINT "ClipDiscussion_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ChummeCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipDiscussion" ADD CONSTRAINT "ClipDiscussion_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ChummeSubCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipDiscussion" ADD CONSTRAINT "ClipDiscussion_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClipDiscussion" ADD CONSTRAINT "ClipDiscussion_rootMessageId_fkey" FOREIGN KEY ("rootMessageId") REFERENCES "RoomMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleEvent" ADD CONSTRAINT "CircleEvent_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ChummeCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleEvent" ADD CONSTRAINT "CircleEvent_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleEventRsvp" ADD CONSTRAINT "CircleEventRsvp_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "CircleEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CircleEventRsvp" ADD CONSTRAINT "CircleEventRsvp_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

