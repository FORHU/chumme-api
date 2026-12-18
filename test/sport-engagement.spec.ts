import { strict as assert } from "assert";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { UserRole } from "@prisma/client";
import SportEngagementRepo from "../src/repositories/sport-engagement.repository";
import SportEngagementSvc, {
  predictionsOpen,
} from "../src/services/sport-engagement.service";
import SportReminderWorker from "../src/services/sport-reminder-worker.service";
import PushSvc from "../src/services/push.service";
import UserRepo from "../src/repositories/user.repository";
import SportRepo from "../src/repositories/sport.repository";
import { prisma } from "../src/utils/prisma";
import router from "../src/routes/sport-engagement.route";

const originals = new Map<any, Record<string, unknown>>();
function stub(target: any, method: string, implementation: any) {
  if (!originals.has(target)) originals.set(target, {});
  const methods = originals.get(target)!;
  if (!(method in methods)) methods[method] = target[method];
  target[method] = implementation;
}

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: "event",
    status: "SCHEDULED",
    gameDate: new Date(Date.now() + 4 * 60_000),
    homeTeam: { id: "home", abbreviation: "HOM" },
    awayTeam: { id: "away", abbreviation: "AWY" },
    league: { espnSport: "soccer" },
    ...overrides,
  };
}

afterEach(() => {
  for (const [target, methods] of originals)
    for (const [name, implementation] of Object.entries(methods))
      target[name] = implementation;
  originals.clear();
});

function summaryStubs(match = event()) {
  stub(SportEngagementRepo, "event", async () => match);
  stub(SportEngagementRepo, "prediction", async () => ({ choice: "HOME" }));
  stub(SportEngagementRepo, "predictionCounts", async () => [
    { choice: "HOME", _count: { _all: 2 } },
    { choice: "AWAY", _count: { _all: 1 } },
  ]);
  stub(SportEngagementRepo, "reminder", async () => null);
  stub(PushSvc, "isEnabled", () => true);
}

describe("sports participation", () => {
  it("follows active teams and rejects missing teams without writing", async () => {
    const writes: unknown[] = [];
    stub(SportEngagementRepo, "team", async () => null);
    stub(SportEngagementRepo, "follow", async (...args: unknown[]) =>
      writes.push(args),
    );
    await assert.rejects(
      () => SportEngagementSvc.follow("fan", "unknown"),
      /not found/,
    );
    assert.equal(writes.length, 0);
    stub(SportEngagementRepo, "team", async () => ({ id: "home" }));
    await SportEngagementSvc.follow("fan", "home");
    assert.deepEqual(writes, [["fan", "home"]]);
  });

  it("closes picks exactly at kickoff, and throughout live or postponed games", () => {
    const now = new Date();
    assert.equal(
      predictionsOpen({ status: "SCHEDULED", gameDate: now }, now),
      false,
    );
    assert.equal(
      predictionsOpen(
        { status: "SCHEDULED", gameDate: new Date(now.getTime() + 1) },
        now,
      ),
      true,
    );
    for (const status of [
      "IN_PROGRESS",
      "HALFTIME",
      "FINAL",
      "POSTPONED",
      "CANCELLED",
      "DELAYED",
    ])
      assert.equal(
        predictionsOpen(
          { status, gameDate: new Date(now.getTime() + 10000) },
          now,
        ),
        false,
      );
  });

  it("returns aggregate counts and only the viewer's own pick", async () => {
    summaryStubs();
    const reads: unknown[] = [];
    stub(SportEngagementRepo, "prediction", async (...args: unknown[]) => {
      reads.push(args);
      return { choice: "AWAY" };
    });
    const summary = await SportEngagementSvc.summary("viewer", "event");
    assert.deepEqual(summary.votes, { HOME: 2, AWAY: 1, DRAW: 0 });
    assert.equal(summary.myPrediction, "AWAY");
    assert.deepEqual(reads, [["viewer", "event"]]);
    assert.equal((summary as any).users, undefined);
  });

  it("refuses late votes and draw votes outside soccer before writing", async () => {
    let writes = 0;
    stub(SportEngagementRepo, "vote", async () => {
      writes++;
    });
    summaryStubs(event({ status: "IN_PROGRESS" }));
    await assert.rejects(
      () => SportEngagementSvc.vote("fan", "event", "HOME"),
      /kickoff/,
    );
    summaryStubs(event({ league: { espnSport: "basketball" } }));
    await assert.rejects(
      () => SportEngagementSvc.vote("fan", "event", "DRAW"),
      /two teams/,
    );
    assert.equal(writes, 0);
  });

  it("rechecks kickoff after locking the fixture, preventing a race with ingestion", async () => {
    summaryStubs();
    let writes = 0;
    stub(prisma, "$transaction", async (operation: any) =>
      operation({
        $queryRaw: async () => [event({ status: "IN_PROGRESS" })],
        sportMatchPrediction: {
          upsert: async () => {
            writes++;
          },
        },
      }),
    );
    await assert.rejects(
      () => SportEngagementSvc.vote("fan", "event", "HOME"),
      /kickoff/,
    );
    assert.equal(writes, 0);
  });

  it("does not claim a reminder was saved when delivery is unavailable", async () => {
    summaryStubs();
    stub(PushSvc, "isEnabled", () => false);
    let writes = 0;
    stub(SportEngagementRepo, "saveReminder", async () => {
      writes++;
    });
    await assert.rejects(
      () => SportEngagementSvc.remind("fan", "event", 10),
      (error: any) => error.statusCode === 503,
    );
    await assert.rejects(
      () => SportEngagementSvc.remind("fan", "event", 11),
      /5, 10 or 30/,
    );
    assert.equal(writes, 0);
  });

  it("keeps postponed reminders waiting and marks old unsent reminders expired", async () => {
    summaryStubs(event({ status: "POSTPONED" }));
    stub(SportEngagementRepo, "reminder", async () => ({
      minutesBefore: 10,
      attempts: 0,
      notifiedAt: null,
    }));
    assert.equal(
      (await SportEngagementSvc.summary("fan", "event")).reminder?.status,
      "waiting",
    );
    stub(SportEngagementRepo, "event", async () => event({ status: "FINAL" }));
    assert.equal(
      (await SportEngagementSvc.summary("fan", "event")).reminder?.status,
      "expired",
    );
  });

  it("applies followed team IDs in the database before limiting fixtures, including an empty follow list", async () => {
    let query: any;
    stub(prisma.sportEvent, "findMany", async (args: unknown) => {
      query = args;
      return [];
    });
    await SportRepo.findFixtures({
      from: new Date(),
      to: new Date(),
      limit: 10,
      teamIds: [],
    });
    assert.deepEqual(query.where.AND, [
      { OR: [{ homeTeamId: { in: [] } }, { awayTeamId: { in: [] } }] },
    ]);
    assert.equal(query.take, 10);
  });
});

describe("kickoff reminder delivery", () => {
  function delivery() {
    const match = event();
    const messages: any[] = [];
    const finishes: any[] = [];
    stub(PushSvc, "isEnabled", () => true);
    stub(SportEngagementRepo, "pendingReminders", async () => [
      { userId: "fan", eventId: "event", minutesBefore: 10, event: match },
    ]);
    stub(SportEngagementRepo, "claimReminder", async () => ({ count: 1 }));
    stub(SportEngagementRepo, "event", async () => match);
    stub(SportEngagementRepo, "finishReminder", async (...args: any[]) =>
      finishes.push(args),
    );
    stub(PushSvc, "sendToUsers", async (...args: any[]) => {
      messages.push(args);
      return { sent: 1, failed: 0, pruned: 0, skipped: 0 };
    });
    return { messages, finishes };
  }

  it("sends only after claiming, with a direct link to the fixture", async () => {
    const { messages, finishes } = delivery();
    await SportReminderWorker.deliverDue();
    assert.deepEqual(messages[0][0], ["fan"]);
    assert.deepEqual(messages[0][1].data, {
      type: "sport_kickoff",
      eventId: "event",
    });
    assert.equal(finishes[0][4], true);
  });

  it("does not duplicate a reminder claimed by another worker", async () => {
    const { messages, finishes } = delivery();
    stub(SportEngagementRepo, "claimReminder", async () => ({ count: 0 }));
    await SportReminderWorker.deliverDue();
    assert.equal(messages.length, 0);
    assert.equal(finishes.length, 0);
  });

  it("rechecks a postponed or moved kickoff before notifying", async () => {
    const { messages, finishes } = delivery();
    stub(SportEngagementRepo, "event", async () =>
      event({ gameDate: new Date(Date.now() + 60 * 60_000) }),
    );
    await SportReminderWorker.deliverDue();
    assert.equal(messages.length, 0);
    assert.equal(finishes[0][4], false);
    assert.equal(finishes[0][5], true);
  });

  it("retries missing or failed delivery without marking it sent", async () => {
    const { finishes } = delivery();
    stub(PushSvc, "sendToUsers", async () => ({
      sent: 0,
      failed: 0,
      pruned: 0,
      skipped: 0,
    }));
    await SportReminderWorker.deliverDue();
    assert.equal(finishes[0][4], false);
  });
});

describe("authenticated sports engagement routes", () => {
  const app = express().use(express.json()).use("/sports", router);
  const token = jwt.sign(
    { userId: "viewer" },
    process.env.ACCESS_TOKEN_SECRET!,
  );

  beforeEach(() => {
    stub(UserRepo, "findUserForAuth", async () => ({
      id: "viewer",
      role: UserRole.USER,
      isDeleted: false,
    }));
  });

  it("requires authentication to access saved teams and private match preferences", async () => {
    for (const url of [
      "/sports/following",
      "/sports/fixtures/event/engagement",
    ])
      assert.equal((await request(app).get(url)).status, 401);
  });

  it("ignores forged account identity and scopes cancellation to the authenticated fan", async () => {
    let caller: unknown;
    stub(SportEngagementSvc, "cancelReminder", async (...args: unknown[]) => {
      caller = args;
    });
    const response = await request(app)
      .delete("/sports/fixtures/event/reminder")
      .set("Authorization", `Bearer ${token}`)
      .send({ userId: "someone-else" });
    assert.equal(response.status, 200);
    assert.deepEqual(caller, ["viewer", "event"]);
  });

  it("rejects malformed predictions and reminder intervals", async () => {
    const vote = await request(app)
      .put("/sports/fixtures/event/prediction")
      .set("Authorization", `Bearer ${token}`)
      .send({ choice: "INVALID" });
    assert.equal(vote.status, 400);
    const reminder = await request(app)
      .put("/sports/fixtures/event/reminder")
      .set("Authorization", `Bearer ${token}`)
      .send({ minutesBefore: -1 });
    assert.equal(reminder.status, 400);
  });
});
