import { SportPredictionChoice } from "@prisma/client";
import { prisma } from "../utils/prisma";
import { BadRequestError, NotFoundError } from "../utils/error.util";

const teamSelect = {
  id: true,
  espnId: true,
  name: true,
  displayName: true,
  abbreviation: true,
  logoUrl: true,
  color: true,
  alternateColor: true,
} as const;
const eventInclude = {
  homeTeam: { select: teamSelect },
  awayTeam: { select: teamSelect },
  league: { select: { espnSport: true } },
} as const;

export default class SportEngagementRepo {
  static follows(userId: string) {
    return prisma.sportTeamFollow.findMany({
      where: { userId, team: { isActive: true } },
      select: { team: { select: teamSelect } },
      orderBy: { createdAt: "asc" },
    });
  }

  static team(teamId: string) {
    return prisma.sportTeam.findFirst({
      where: { id: teamId, isActive: true },
      select: teamSelect,
    });
  }

  static follow(userId: string, teamId: string) {
    return prisma.sportTeamFollow.upsert({
      where: { userId_teamId: { userId, teamId } },
      create: { userId, teamId },
      update: {},
    });
  }

  static unfollow(userId: string, teamId: string) {
    return prisma.sportTeamFollow.deleteMany({ where: { userId, teamId } });
  }

  static event(eventId: string) {
    return prisma.sportEvent.findUnique({
      where: { id: eventId },
      include: eventInclude,
    });
  }

  static reminder(userId: string, eventId: string) {
    return prisma.sportMatchReminder.findUnique({
      where: { userId_eventId: { userId, eventId } },
    });
  }

  static saveReminder(userId: string, eventId: string, minutesBefore: number) {
    return prisma.sportMatchReminder.upsert({
      where: { userId_eventId: { userId, eventId } },
      create: { userId, eventId, minutesBefore },
      update: {
        minutesBefore,
        notifiedAt: null,
        claimUntil: null,
        attempts: 0,
      },
    });
  }

  static cancelReminder(userId: string, eventId: string) {
    return prisma.sportMatchReminder.deleteMany({ where: { userId, eventId } });
  }

  static prediction(userId: string, eventId: string) {
    return prisma.sportMatchPrediction.findUnique({
      where: { userId_eventId: { userId, eventId } },
    });
  }

  static predictionCounts(eventId: string) {
    return prisma.sportMatchPrediction.groupBy({
      by: ["choice"],
      where: { eventId },
      _count: { _all: true },
    });
  }

  static async vote(
    userId: string,
    eventId: string,
    choice: SportPredictionChoice,
  ) {
    return prisma.$transaction(async (tx) => {
      // Lock the fixture so ingestion cannot change its status during the vote.
      const events = await tx.$queryRaw<
        Array<{ id: string; status: string; gameDate: Date }>
      >`
        SELECT "id", "status", "gameDate" FROM "SportEvent" WHERE "id" = ${eventId} FOR UPDATE
      `;
      const event = events[0];
      if (!event) throw new NotFoundError("Match not found");
      if (
        event.status !== "SCHEDULED" ||
        event.gameDate.getTime() <= Date.now()
      )
        throw new BadRequestError("Predictions close at kickoff");
      return tx.sportMatchPrediction.upsert({
        where: { userId_eventId: { userId, eventId } },
        create: { userId, eventId, choice },
        update: { choice },
      });
    });
  }

  static pendingReminders(now: Date) {
    return prisma.sportMatchReminder.findMany({
      where: {
        notifiedAt: null,
        attempts: { lt: 3 },
        AND: [
          { OR: [{ claimUntil: null }, { claimUntil: { lte: now } }] },
          {
            OR: [5, 10, 30].map((minutesBefore) => ({
              minutesBefore,
              event: {
                gameDate: {
                  lte: new Date(now.getTime() + minutesBefore * 60_000),
                },
              },
            })),
          },
        ],
        event: {
          status: "SCHEDULED",
          gameDate: { gt: now, lte: new Date(now.getTime() + 30 * 60_000) },
        },
        user: { isActive: true, isDeleted: false },
      },
      include: { event: { include: eventInclude } },
      // Only due rows enter this bounded page, including at busy kickoffs.
      orderBy: [{ event: { gameDate: "asc" } }, { minutesBefore: "desc" }],
      take: 500,
    });
  }

  static claimReminder(
    userId: string,
    eventId: string,
    minutesBefore: number,
    now: Date,
  ) {
    return prisma.sportMatchReminder.updateMany({
      where: {
        userId,
        eventId,
        minutesBefore,
        notifiedAt: null,
        attempts: { lt: 3 },
        OR: [{ claimUntil: null }, { claimUntil: { lte: now } }],
        event: {
          status: "SCHEDULED",
          gameDate: {
            gt: now,
            lte: new Date(now.getTime() + minutesBefore * 60_000),
          },
        },
      },
      data: {
        claimUntil: new Date(now.getTime() + 120_000),
        attempts: { increment: 1 },
      },
    });
  }

  static finishReminder(
    userId: string,
    eventId: string,
    claimedAt: Date,
    now: Date,
    delivered: boolean,
    deferred = false,
  ) {
    return prisma.sportMatchReminder.updateMany({
      where: {
        userId,
        eventId,
        claimUntil: new Date(claimedAt.getTime() + 120_000),
      },
      data: deferred
        ? { claimUntil: null, attempts: { decrement: 1 } }
        : delivered
          ? { notifiedAt: now, claimUntil: null }
          : { claimUntil: new Date(now.getTime() + 60_000) },
    });
  }
}
