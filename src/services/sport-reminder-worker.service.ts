import cron, { ScheduledTask } from "node-cron";
import SportEngagementRepo from "../repositories/sport-engagement.repository";
import PushSvc from "./push.service";
import logger from "../utils/logger";

export default class SportReminderWorker {
  private static task: ScheduledTask | null = null;
  private static running: Promise<void> | null = null;

  static start() {
    if (this.task) return;
    this.task = cron.schedule("*/30 * * * * *", () => this.tick());
    void this.tick();
  }

  private static tick() {
    if (this.running) return this.running;
    this.running = this.deliverDue()
      .catch((error) => {
        logger.error("[SportReminders] Delivery tick failed", {
          code: error?.code || error?.name,
        });
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  static async stop() {
    this.task?.stop();
    this.task = null;
    await this.running;
  }

  static async deliverDue(now = new Date()) {
    if (!PushSvc.isEnabled()) return;
    const reminders = await SportEngagementRepo.pendingReminders(now);
    for (let offset = 0; offset < reminders.length; offset += 10) {
      await Promise.all(
        reminders.slice(offset, offset + 10).map((reminder) =>
          this.deliverOne(reminder).catch((error) => {
            logger.warn("[SportReminders] Reminder processing failed", {
              code: error?.code || error?.name,
            });
          }),
        ),
      );
    }
  }

  private static async deliverOne(
    reminder: Awaited<
      ReturnType<typeof SportEngagementRepo.pendingReminders>
    >[number],
  ) {
    const now = new Date();
    if (
      reminder.event.gameDate.getTime() - reminder.minutesBefore * 60_000 >
      now.getTime()
    )
      return;
    const claimed = await SportEngagementRepo.claimReminder(
      reminder.userId,
      reminder.eventId,
      reminder.minutesBefore,
      now,
    );
    if (!claimed.count) return;
    let delivered = false;
    let deferred = false;
    try {
      const event = await SportEngagementRepo.event(reminder.eventId);
      const current = new Date();
      if (
        !event ||
        event.status !== "SCHEDULED" ||
        event.gameDate <= current ||
        event.gameDate.getTime() - reminder.minutesBefore * 60_000 >
          current.getTime()
      ) {
        deferred = true;
        return;
      }
      const result = await PushSvc.sendToUsers([reminder.userId], {
        title: `${event.homeTeam.abbreviation} vs ${event.awayTeam.abbreviation}`,
        body: "Kickoff is coming up. Join the match room and share your prediction.",
        data: { type: "sport_kickoff", eventId: event.id },
      });
      delivered = result.sent > 0;
    } catch (error: any) {
      logger.warn("[SportReminders] Delivery failed", {
        code: error?.code || error?.name,
      });
    } finally {
      await SportEngagementRepo.finishReminder(
        reminder.userId,
        reminder.eventId,
        now,
        new Date(),
        delivered,
        deferred,
      );
    }
  }
}
