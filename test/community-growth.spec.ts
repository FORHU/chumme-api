import { strict as assert } from "assert";
import axios from "axios";
import {
  communityLocalStart, conversationRank, hashInvite, newInviteToken,
  nextCommunityOccurrence, parseConversationClip,
} from "../src/utils/community-growth.util";
import CommunityGrowthSvc, { inviteIsActive } from "../src/services/community-growth.service";
import CircleAccessSvc from "../src/services/circle-access.service";
import AccessRepo from "../src/repositories/chumme-category-access.repository";
import { TikTokConnector } from "../src/services/net-communities/connectors/tiktok-connector.service";
import TikTokConnectionSvc from "../src/services/tiktok-connection.service";
import { prisma } from "../src/utils/prisma";
import CacheUtil from "../src/utils/cache.util";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { UserRole } from "@prisma/client";
import UserRepo from "../src/repositories/user.repository";
import router from "../src/routes/community-growth.route";
import CommunityMetricsSvc from "../src/services/community-metrics.service";
import RoomMediaPolicySvc from "../src/services/room-media-policy.service";
import S3Util from "../src/utils/s3.util";
import { redact, redactString } from "../src/utils/log-redact.util";

const originals = new Map<any, Map<string, any>>();
function stub(target: any, name: string, implementation: any) {
  if (!originals.has(target)) originals.set(target, new Map());
  if (!originals.get(target)!.has(name)) originals.get(target)!.set(name, target[name]);
  target[name] = implementation;
}
afterEach(() => { for (const [target, methods] of originals) for (const [name, implementation] of methods) target[name] = implementation; originals.clear(); });

describe("conversation sources and invitation capabilities", () => {
  it("normalizes video links and removes tracking parameters", () => {
    assert.deepEqual(parseConversationClip("https://youtu.be/abcdefghijk?si=tracking"), { platform: "YOUTUBE", videoId: "abcdefghijk", url: "https://www.youtube.com/watch?v=abcdefghijk" });
    assert.equal(parseConversationClip("https://www.youtube.com/shorts/abcdefghijk").videoId, "abcdefghijk");
    assert.equal(parseConversationClip("https://www.tiktok.com/@creator/video/1234567890123?track=1").url, "https://www.tiktok.com/@creator/video/1234567890123");
  });
  for (const url of ["http://youtube.com/watch?v=abcdefghijk", "https://youtube.com.evil.test/watch?v=abcdefghijk", "https://youtube.com@evil.test/watch?v=abcdefghijk", "https://user:pass@youtube.com/watch?v=abcdefghijk", "https://127.0.0.1/video/12345", "https://vm.tiktok.com/short", "https://www.tiktok.com/@creator", "https://youtube.com/playlist?list=test", "https://youtube.com:8443/watch?v=abcdefghijk"])
    it(`rejects unsupported source ${url}`, () => assert.throws(() => parseConversationClip(url)));
  it("creates unpredictable invitation tokens and stores a one-way hash", () => {
    const a = newInviteToken(), b = newInviteToken();
    assert.match(a, /^[A-Za-z0-9_-]{43}$/); assert.notEqual(a, b);
    assert.match(hashInvite(a), /^[a-f0-9]{64}$/); assert.notEqual(hashInvite(a), a);
  });
  it("expires exactly at the boundary and honors revocation and capacity", () => {
    const now = new Date();
    const invite = { expiresAt: new Date(now.getTime() + 1), revokedAt: null, uses: 0, maxUses: 1 };
    assert.equal(inviteIsActive(invite, now), true);
    assert.equal(inviteIsActive({ ...invite, expiresAt: now }, now), false);
    assert.equal(inviteIsActive({ ...invite, revokedAt: now }, now), false);
    assert.equal(inviteIsActive({ ...invite, uses: 1 }, now), false);
  });
});

describe("community gatherings and participation", () => {
  it("converts a Philippine wall clock independently of the server timezone", () => {
    assert.equal(communityLocalStart("2027-01-10T19:30", "Asia/Manila").toISOString(), "2027-01-10T11:30:00.000Z");
  });
  it("rejects nonexistent and ambiguous local times", () => {
    assert.throws(() => communityLocalStart("2027-03-14T02:30", "America/New_York"), /does not exist/);
    assert.throws(() => communityLocalStart("2027-11-07T01:30", "America/New_York"), /occurs twice/);
    assert.throws(() => communityLocalStart("2027-01-10T19:30", "Not/AZone"), /timezone/);
  });
  it("keeps weekly gatherings at the same wall clock across daylight saving", () => {
    const event = { startsAt: new Date("2027-03-07T15:00:00Z"), durationMinutes: 30, timeZone: "America/New_York", weekly: true };
    assert.equal(nextCommunityOccurrence(event, new Date("2027-03-08T00:00:00Z"))?.toISOString(), "2027-03-14T14:00:00.000Z");
  });
  it("keeps an ongoing occurrence and advances only when it ends", () => {
    const event = { startsAt: new Date("2027-01-01T12:00Z"), durationMinutes: 30, timeZone: "UTC", weekly: true };
    assert.equal(nextCommunityOccurrence(event, new Date("2027-01-01T12:29Z"))?.toISOString(), event.startsAt.toISOString());
    assert.equal(nextCommunityOccurrence(event, new Date("2027-01-01T12:30Z"))?.toISOString(), "2027-01-08T12:00:00.000Z");
    assert.equal(nextCommunityOccurrence({ ...event, weekly: false }, new Date("2027-01-01T12:30Z")), null);
  });
  it("ranks member conversation above silent external virality", () => {
    assert.ok(conversationRank(0, 1, 1) > conversationRank(1e12, 0, 0));
    assert.ok(conversationRank(0, 5, 5) > conversationRank(0, 1, 20));
  });
});

describe("community membership and publishing", () => {
  it("does not record an acceptance when another join filled the invitation", async () => {
    let writes = 0;
    const tx = { circleInvite: { fields: { uses: "usage-field" }, updateMany: async () => ({ count: 0 }) }, circleInviteVisit: { upsert: async () => { writes++; } } };
    await assert.rejects(() => (CommunityGrowthSvc as any).acceptInvite(tx, "invite", "member"), /full or expired/);
    assert.equal(writes, 0);
  });
  it("a repeated approval does not consume an invitation twice", async () => {
    stub(CommunityGrowthSvc, "owner", async () => ({ id: "c" }));
    stub(prisma, "$transaction", async (work: any) => work({ $queryRaw: async () => [], circleJoinRequest: { findFirst: async () => ({ id: "request", status: "APPROVED" }) } }));
    assert.deepEqual(await CommunityGrowthSvc.review("c", "owner", "request", true), { status: "APPROVED" });
  });
  it("preserves AI disclosure metadata when attaching an owned introduction", async () => {
    let metadata: any;
    const syntheticVoice = { generatedBy: "owner", model: "google-tts" };
    stub(prisma.file, "findFirst", async () => ({ fileUrl: "https://storage.test/intro.mp3", metaData: { syntheticVoice, duration: 4 } }));
    stub(S3Util, "getKeyFromUrl", () => "synthetic/intro.mp3");
    stub(RoomMediaPolicySvc, "assertAllowed", async () => ({ duration: 4.2 }));
    stub(prisma.file, "update", async (query: any) => { metadata = query.data.metaData; });
    await CommunityGrowthSvc.validateIntro("intro", "owner", "room");
    assert.deepEqual(metadata.syntheticVoice, syntheticVoice);
    assert.equal(metadata.duration, 4.2);
    await assert.rejects(() => CommunityGrowthSvc.validateIntro("intro", "other", "room"), /recorded or generated/);
  });
  it("requires a grant for a public Circle with membership rules", async () => {
    stub(AccessRepo, "hasGrant", async () => false);
    const category = { id: "c", ownerId: "owner", visibility: "PUBLIC" as const, membershipRequired: true };
    assert.equal(await CircleAccessSvc.hasAccess(category, "visitor"), false);
    assert.equal(await CircleAccessSvc.hasAccess(category, "owner"), true);
    stub(AccessRepo, "hasGrant", async () => true);
    assert.equal(await CircleAccessSvc.hasAccess(category, "member"), true);
  });
  it("does not let a non-owner create an invitation", async () => {
    stub(prisma.chummeCategory, "findFirst", async () => ({ id: "c", ownerId: "owner" }));
    await assert.rejects(() => CommunityGrowthSvc.createInvite("c", "other", { label: "Visitors", expiresInDays: 7 }), /owner/);
  });
  it("does not bypass approval just because an old room membership exists", async () => {
    let requestStatus: string | undefined;
    const tx = {
      $queryRaw: async () => [],
      chummeCategory: { findFirst: async () => ({ id: "c", ownerId: "owner", visibility: "PUBLIC", membershipRequired: true, membershipApproval: true, membershipQuestions: ["Why join?"] }) },
      chummeCategoryAccess: { findUnique: async () => null },
      roomUserChat: { findFirst: async () => ({ id: "stale-membership" }) },
      circleJoinRequest: { findUnique: async () => null, upsert: async ({ create }: any) => { requestStatus = create.status; } },
    };
    stub(prisma, "$transaction", async (work: any) => work(tx));
    assert.deepEqual(await CommunityGrowthSvc.join("c", "visitor", { answers: ["To listen"], acceptRules: true }), { status: "PENDING" });
    assert.equal(requestStatus, "PENDING");
    await assert.rejects(() => CommunityGrowthSvc.join("c", "visitor", { answers: [], acceptRules: true }), /every membership question/);
  });
  it("returns an already published discussion without duplicate messages", async () => {
    const current = { id: "d", status: "PUBLISHED", rootMessageId: "root", roomId: "room", hostIntroFileId: "intro" };
    stub(CommunityGrowthSvc, "owner", async () => ({ id: "c" }));
    stub(CommunityGrowthSvc, "validateIntro", async () => undefined);
    stub(prisma.clipDiscussion, "findFirst", async () => current);
    stub(prisma, "$transaction", async (work: any) => work({ $queryRaw: async () => [], clipDiscussion: { findUniqueOrThrow: async () => current } }));
    stub(CacheUtil, "delByPattern", async () => undefined);
    assert.equal(await CommunityGrowthSvc.publish("c", "owner", "d"), current);
  });
  it("requires a host introduction before publishing", async () => {
    stub(CommunityGrowthSvc, "owner", async () => ({ id: "c" }));
    stub(prisma.clipDiscussion, "findFirst", async () => ({ id: "d", hostIntroFileId: null }));
    await assert.rejects(() => CommunityGrowthSvc.publish("c", "owner", "d"), /host voice introduction/);
  });
  it("rejects cross-community invitation tokens before a join is written", async () => {
    const tx = { $queryRaw: async () => [], chummeCategory: { findFirst: async () => ({ id: "c", ownerId: "owner", visibility: "PRIVATE" }) }, chummeCategoryAccess: { findUnique: async () => null }, circleInvite: { findUnique: async () => ({ categoryId: "another" }) } };
    stub(prisma, "$transaction", async (work: any) => work(tx));
    await assert.rejects(() => CommunityGrowthSvc.join("c", "visitor", { answers: [], acceptRules: true, inviteToken: newInviteToken() }), /Invitation not found/);
  });
});

describe("TikTok supported ingestion", () => {
  it("searches the imported catalog without scraping or an invented discovery API", async () => {
    let filter: any;
    stub(prisma.socialFeedItem, "findMany", async (query: any) => { filter = query.where; return []; });
    assert.deepEqual(await new TikTokConnector().searchContent("basketball", 10), []);
    assert.equal(filter.socialPlatform, "TIKTOK");
    assert.equal(filter.title.contains, "basketball");
  });
  it("sanitizes provider errors so credentials cannot leak", async () => {
    stub(axios, "request", async () => { throw new Error("Bearer sensitive-token"); });
    await assert.rejects(() => TikTokConnector.profile("sensitive-token"), (e: any) => e.statusCode === 503 && !e.message.includes("sensitive-token"));
  });
  it("requires an owned creator connection before sync", async () => {
    let where: any;
    stub(prisma.sessionSocialAccount, "findUnique", async (query: any) => { where = query.where; return null; });
    await assert.rejects(() => TikTokConnectionSvc.sync("me"), /Connect your TikTok/);
    assert.deepEqual(where, { userId_platform: { userId: "me", platform: "tiktok" } });
  });
});

describe("community HTTP permissions and validation", () => {
  const app = express().use(express.json()).use("/community", router);
  const token = jwt.sign({ userId: "viewer" }, process.env.ACCESS_TOKEN_SECRET!);
  beforeEach(() => stub(UserRepo, "findUserForAuth", async () => ({ id: "viewer", role: UserRole.USER, isDeleted: false })));
  it("requires authentication for member data, metrics, applications and creator syncing", async () => {
    for (const path of ["/circles/c", "/circles/c/invites", "/circles/c/requests", "/circles/c/metrics", "/invites/token"])
      assert.equal((await request(app).get(`/community${path}`)).status, 401);
    assert.equal((await request(app).post("/community/tiktok/sync").send({})).status, 401);
  });
  it("scopes review to the authenticated owner and rejects forged actor fields", async () => {
    let args: unknown[] | undefined;
    stub(CommunityGrowthSvc, "review", async (...values: unknown[]) => { args = values; return { status: "APPROVED" }; });
    const path = "/community/circles/c/requests/r";
    assert.equal((await request(app).put(path).set("Authorization", `Bearer ${token}`).send({ approve: true, userId: "owner" })).status, 400);
    assert.equal((await request(app).put(path).set("Authorization", `Bearer ${token}`).send({ approve: true })).status, 200);
    assert.deepEqual(args, ["c", "viewer", "r", true]);
  });
  it("rejects missing consent, too many questions, and invalid participation goals", async () => {
    for (const [path, body] of [
      ["join", { acceptRules: false }],
      ["settings", { requireApproval: true, questions: ["one", "two", "three", "four"] }],
      ["discussions", { sourceUrl: "https://youtu.be/abcdefghijk", title: "Clip", question: "What do you think?", participationGoal: 0 }],
    ] as const) {
      const call = path === "settings" ? request(app).put(`/community/circles/c/${path}`) : request(app).post(`/community/circles/c/${path}`);
      assert.equal((await call.set("Authorization", `Bearer ${token}`).send(body)).status, 400);
    }
  });
  it("converts the event wall clock and refuses conflicting time inputs", async () => {
    let startsAt: Date | undefined;
    stub(CommunityGrowthSvc, "createEvent", async (_c: string, userId: string, input: any) => { assert.equal(userId, "viewer"); startsAt = input.startsAt; return { id: "event" }; });
    const path = "/community/circles/c/events";
    const body = { title: "Weekly welcome", startsAtLocal: "2027-01-10T19:00", timeZone: "Asia/Manila", weekly: true };
    assert.equal((await request(app).post(path).set("Authorization", `Bearer ${token}`).send(body)).status, 200);
    assert.equal(startsAt?.toISOString(), "2027-01-10T11:00:00.000Z");
    assert.equal((await request(app).post(path).set("Authorization", `Bearer ${token}`).send({ ...body, startsAt: "2027-01-10T11:00:00Z" })).status, 400);
  });
  it("does not expose internal database errors to members", async () => {
    stub(CommunityGrowthSvc, "home", async () => { throw new Error("postgres://secret-password@private-host"); });
    const response = await request(app).get("/community/circles/c").set("Authorization", `Bearer ${token}`);
    assert.equal(response.status, 500); assert.ok(!JSON.stringify(response.body).includes("secret-password"));
  });
});

describe("creator connection and meaningful community metrics", () => {
  it("redacts invitation capabilities, OAuth codes, and connection credentials", () => {
    const invite = "a".repeat(43);
    assert.ok(!redactString(`https://api.test/api/v1/community/join/${invite}`).includes(invite));
    assert.equal(redactString("https://api.test/callback?code=provider-secret&state=browser-secret"), "https://api.test/callback?code=[REDACTED]&state=[REDACTED]");
    assert.deepEqual(redact({ inviteToken: invite, client_secret: "secret", refresh_token: "refresh" }), { inviteToken: "[REDACTED]", client_secret: "[REDACTED]", refresh_token: "[REDACTED]" });
  });
  it("refuses callback CSRF before exchanging a provider code", async () => {
    let called = false;
    stub(axios, "post", async () => { called = true; });
    await assert.rejects(() => TikTokConnectionSvc.complete("code", "state", "different-browser"), /expired/);
    assert.equal(called, false);
  });
  it("protects private and approval-gated conversations from public ranking", async () => {
    let query = "";
    stub(prisma, "$queryRaw", async (strings: TemplateStringsArray) => { query = strings.join("?"); return []; });
    await CommunityMetricsSvc.voiceSignals();
    assert.match(query, /c.visibility = 'PUBLIC'/);
    assert.match(query, /NOT c\."membershipRequired"/);
    assert.match(query, /syntheticVoice/);
    assert.match(query, /authorId" <> d\."authorId/);
  });
  it("returns no invented retention or conversion percentage without a baseline", async () => {
    stub(CommunityGrowthSvc, "owner", async () => ({}));
    stub(prisma, "$queryRaw", async () => []);
    stub(prisma.circleInviteVisit, "count", async () => 0);
    stub(prisma.circleJoinRequest, "count", async () => 0);
    const metrics = await CommunityMetricsSvc.dashboard("circle", "owner");
    assert.equal(metrics.retentionPercent, null);
    assert.equal(metrics.inviteConversionPercent, null);
    assert.equal(metrics.contributors, 0);
  });
});
