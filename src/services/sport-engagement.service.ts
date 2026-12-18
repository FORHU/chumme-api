import { SportPredictionChoice } from "@prisma/client";
import SportEngagementRepo from "../repositories/sport-engagement.repository";
import PushSvc from "./push.service";
import { BadRequestError, NotFoundError } from "../utils/error.util";

export function predictionsOpen(
  event: { status: string; gameDate: Date },
  now = new Date(),
) {
  return (
    event.status === "SCHEDULED" && event.gameDate.getTime() > now.getTime()
  );
}

export default class SportEngagementSvc {
  static async follows(userId: string) {
    return (await SportEngagementRepo.follows(userId)).map(
      (follow) => follow.team,
    );
  }

  static async follow(userId: string, teamId: string) {
    if (!(await SportEngagementRepo.team(teamId)))
      throw new NotFoundError("Team not found");
    await SportEngagementRepo.follow(userId, teamId);
  }

  static unfollow(userId: string, teamId: string) {
    return SportEngagementRepo.unfollow(userId, teamId);
  }

  static async summary(userId: string, eventId: string) {
    const event = await SportEngagementRepo.event(eventId);
    if (!event) throw new NotFoundError("Match not found");
    const [prediction, counts, reminder] = await Promise.all([
      SportEngagementRepo.prediction(userId, eventId),
      SportEngagementRepo.predictionCounts(eventId),
      SportEngagementRepo.reminder(userId, eventId),
    ]);
    const votes = { HOME: 0, AWAY: 0, DRAW: 0 };
    for (const row of counts) votes[row.choice] = row._count._all;
    const waiting = ["POSTPONED", "DELAYED"].includes(event.status);
    return {
      predictionsOpen: predictionsOpen(event),
      drawAllowed: event.league.espnSport === "soccer",
      myPrediction: prediction?.choice ?? null,
      votes,
      reminder: reminder
        ? {
            minutesBefore: reminder.minutesBefore,
            status: reminder.notifiedAt
              ? "sent"
              : reminder.attempts >= 3
                ? "failed"
                : waiting
                  ? "waiting"
                  : !predictionsOpen(event)
                    ? "expired"
                    : "pending",
          }
        : null,
      remindersAvailable: PushSvc.isEnabled(),
    };
  }

  static async vote(
    userId: string,
    eventId: string,
    choice: SportPredictionChoice,
  ) {
    const event = await SportEngagementRepo.event(eventId);
    if (!event) throw new NotFoundError("Match not found");
    if (!predictionsOpen(event))
      throw new BadRequestError("Predictions close at kickoff");
    if (choice === "DRAW" && event.league.espnSport !== "soccer")
      throw new BadRequestError("Choose one of the two teams for this match");
    await SportEngagementRepo.vote(userId, eventId, choice);
    return this.summary(userId, eventId);
  }

  static async remind(userId: string, eventId: string, minutesBefore: number) {
    if (![5, 10, 30].includes(minutesBefore))
      throw new BadRequestError("Choose a 5, 10 or 30 minute reminder");
    const event = await SportEngagementRepo.event(eventId);
    if (!event) throw new NotFoundError("Match not found");
    if (!predictionsOpen(event))
      throw new BadRequestError("Reminders need a future scheduled kickoff");
    if (!PushSvc.isEnabled())
      throw Object.assign(
        new Error("Kickoff notifications are temporarily unavailable"),
        { statusCode: 503 },
      );
    await SportEngagementRepo.saveReminder(userId, eventId, minutesBefore);
    return this.summary(userId, eventId);
  }

  static cancelReminder(userId: string, eventId: string) {
    return SportEngagementRepo.cancelReminder(userId, eventId);
  }
}
