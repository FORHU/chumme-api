CREATE TYPE "SportPredictionChoice" AS ENUM ('HOME', 'AWAY', 'DRAW');

CREATE TABLE "SportTeamFollow" (
  "userId" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SportTeamFollow_pkey" PRIMARY KEY ("userId", "teamId"),
  CONSTRAINT "SportTeamFollow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SportTeamFollow_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "SportTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "SportTeamFollow_teamId_idx" ON "SportTeamFollow"("teamId");

CREATE TABLE "SportMatchReminder" (
  "userId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "minutesBefore" INTEGER NOT NULL DEFAULT 10 CHECK ("minutesBefore" IN (5, 10, 30)),
  "notifiedAt" TIMESTAMP(3),
  "claimUntil" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SportMatchReminder_pkey" PRIMARY KEY ("userId", "eventId"),
  CONSTRAINT "SportMatchReminder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SportMatchReminder_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "SportEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "SportMatchReminder_notifiedAt_claimUntil_idx" ON "SportMatchReminder"("notifiedAt", "claimUntil");
CREATE INDEX "SportMatchReminder_eventId_idx" ON "SportMatchReminder"("eventId");

CREATE TABLE "SportMatchPrediction" (
  "userId" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "choice" "SportPredictionChoice" NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SportMatchPrediction_pkey" PRIMARY KEY ("userId", "eventId"),
  CONSTRAINT "SportMatchPrediction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SportMatchPrediction_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "SportEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "SportMatchPrediction_eventId_choice_idx" ON "SportMatchPrediction"("eventId", "choice");
