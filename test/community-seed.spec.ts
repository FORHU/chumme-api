import { expect } from "chai";
import { afterEach, describe, it } from "mocha";
import express from "express";
import fs from "fs";
import jwt from "jsonwebtoken";
import path from "path";
import request from "supertest";
import adminSeedRoute from "../src/routes/admin-seed.route";
import UserRepo from "../src/repositories/user.repository";
import CommunitySeedSvc, {
  planCommunitySeed,
  SeedError,
} from "../src/services/community-seed.service";
import { safeErrorResponse } from "../src/middleware/safe-error-response.middleware";

// Offline: the user lookup and the service's database half are stubbed.
const message = (over: Record<string, unknown> = {}) => ({
  key: "hello",
  author: "mira_dlc",
  text: "Hello",
  minutesAgo: 60,
  ...over,
});
const seed = (messages: unknown[] = [message()], over = {}) => ({
  community: { key: "demo", name: "Demo" },
  rooms: [{ key: "lounge", name: "Lounge", messages }],
  ...over,
});
const problems = (body: unknown): string => {
  try {
    planCommunitySeed(body);
  } catch (error) {
    expect(error).to.be.instanceOf(SeedError);
    return (error as SeedError).details!.join("\n");
  }
  throw new Error("expected the seed to be refused");
};

describe("Community seed plan", () => {
  it("is a dry run unless told otherwise", () => {
    expect(planCommunitySeed(seed()).dryRun).to.equal(true);
    expect(planCommunitySeed(seed(undefined, { dryRun: false })).dryRun).to
      .false;
  });

  it("gives the same JSON the same ids, and another community others", () => {
    const a = planCommunitySeed(seed());
    const b = planCommunitySeed(seed());
    const other = planCommunitySeed(
      seed(undefined, { community: { key: "demo-2", name: "Demo" } }),
    );
    expect(a).to.deep.equal(b);
    expect(other.categoryId).not.to.equal(a.categoryId);
    expect(other.rooms[0].messages[0].id).not.to.equal(
      a.rooms[0].messages[0].id,
    );
  });

  it("links replies and makes everyone who posts or reacts a member", () => {
    const [room] = planCommunitySeed(
      seed([
        message({ reactions: [{ author: "kenji.aoki", emoji: "💜" }] }),
        message({
          key: "re",
          author: "tashaB",
          minutesAgo: 5,
          replyTo: "hello",
        }),
      ]),
    ).rooms;
    expect(room.messages[1].parentId).to.equal(room.messages[0].id);
    expect(room.messages[1].depth).to.equal(1);
    expect(room.members.map((m) => m.username)).to.have.members([
      "mira_dlc",
      "kenji.aoki",
      "tashaB",
    ]);
  });

  it("refuses authors who aren't seeded accounts", () => {
    expect(problems(seed([message({ author: "a_real_user" })]))).to.match(
      /not a seeded fan account/,
    );
  });

  it("refuses broken threads, duplicate keys and bad reactions", () => {
    expect(problems(seed([message({ replyTo: "nope" })]))).to.match(
      /not an earlier message/,
    );
    expect(
      problems(
        seed([
          message(),
          message({ key: "re", minutesAgo: 90, replyTo: "hello" }),
        ]),
      ),
    ).to.match(/older than/);
    expect(problems(seed([message(), message()]))).to.match(/used twice/);
    expect(
      problems(
        seed([message({ reactions: [{ author: "tashaB", emoji: "nice" }] })]),
      ),
    ).to.match(/not a single emoji/);
    expect(
      problems(
        seed([
          message({
            reactions: ["💜", "👋", "🔥", "🎉"].map((emoji) => ({
              author: "tashaB",
              emoji,
            })),
          }),
        ]),
      ),
    ).to.match(/more than 3 reactions/);
  });

  it("refuses fields it doesn't know, and too many messages", () => {
    expect(problems(seed([message({ authorId: "x" })]))).to.match(
      /not allowed/,
    );
    const many = Array.from({ length: 501 }, (_, i) =>
      message({ key: `m${i}` }),
    );
    expect(problems(seed(many))).to.match(/limit of 500/);
  });

  it("accepts the Postman collection's examples", () => {
    const file = path.join(
      __dirname,
      "../docs/postman/chumme-seed.postman_collection.json",
    );
    const bodies = JSON.parse(fs.readFileSync(file, "utf8"))
      .item.filter((i: any) => /seed\/community/.test(i.request.url.raw))
      .map((i: any) => JSON.parse(i.request.body.raw));
    expect(bodies.map((b: any) => planCommunitySeed(b).dryRun)).to.deep.equal([
      true,
      false,
    ]);
  });
});

describe("Admin seed routes", () => {
  const app = express();
  app.use(express.json());
  app.use(safeErrorResponse);
  app.use("/seed", adminSeedRoute);

  const findUser = UserRepo.findUserForAuth;
  const seedCommunity = CommunitySeedSvc.seedCommunity;
  afterEach(() => {
    UserRepo.findUserForAuth = findUser;
    CommunitySeedSvc.seedCommunity = seedCommunity;
  });

  const token = jwt.sign({ userId: "u1" }, process.env.ACCESS_TOKEN_SECRET!);
  const as = (role: string) => {
    UserRepo.findUserForAuth = (async () => ({ id: "u1", role })) as any;
  };
  const post = (body: object) =>
    request(app)
      .post("/seed/community")
      .set("Authorization", `Bearer ${token}`)
      .send(body);

  it("needs a token", async () => {
    expect((await request(app).post("/seed/community")).status).to.equal(401);
    expect((await request(app).get("/seed/personas")).status).to.equal(401);
  });

  it("refuses everyone but admins, before the service runs", async () => {
    CommunitySeedSvc.seedCommunity = (async () => {
      throw new Error("must not be reached");
    }) as any;
    for (const role of ["USER", "CREATOR"]) {
      as(role);
      expect((await post(seed())).status).to.equal(403);
    }
  });

  it("passes the admin on as the owner", async () => {
    as("ADMIN");
    let owner: string | undefined;
    CommunitySeedSvc.seedCommunity = (async (_: unknown, id: string) => {
      owner = id;
      return { dryRun: false };
    }) as any;
    const res = await post(seed());
    expect(res.status).to.equal(200);
    expect(res.body.message).to.equal("Seeded");
    expect(owner).to.equal("u1");
  });

  it("answers bad JSON with every problem", async () => {
    as("SUPER_ADMIN");
    const res = await post(seed([message({ author: "x", minutesAgo: -1 })]));
    expect(res.status).to.equal(400);
    expect(res.body.details).to.have.length(2);
  });
});
