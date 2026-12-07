import { strict as assert } from "assert";
import axios from "axios";
import CacheUtil from "../src/utils/cache.util";
import { fetchScoreboard, toEspnDate, toEspnDateRange } from "../src/utils/espn.util";
import SportSvc from "../src/services/sport.service";
import SportRepo from "../src/repositories/sport.repository";
import SportIngestionSvc from "../src/services/sport-ingestion.service";
import SportPollingService from "../src/services/sport-polling.service";
import SportRoomSvc from "../src/services/sport-room.service";
import SportCtrl from "../src/controllers/sport.controller";

const originals = new Map<any, Map<string, any>>();
function stub(target: any, name: string, implementation: any) {
  if (!originals.has(target)) originals.set(target, new Map());
  if (!originals.get(target)!.has(name)) originals.get(target)!.set(name, target[name]);
  target[name] = implementation;
}
beforeEach(() => {
  stub(CacheUtil, "get", async () => null);
  stub(CacheUtil, "set", async () => undefined);
});
afterEach(() => {
  SportPollingService.stop();
  for (const [target, methods] of originals) for (const [name, method] of methods) target[name] = method;
  originals.clear();
});
const league = { id: "nba", name: "NBA", espnSport: "basketball", espnSlug: "nba", pollIntervalSeconds: 0 };
const at = new Date("2026-12-06T12:00:00Z");
const window = { from: new Date("2026-12-06T00:00:00Z"), to: new Date("2026-12-06T23:59:59Z") };
function fixture(id = "old", overrides: any = {}) {
  return { id, espnId: id, gameDate: at, status: "FINAL", homeScore: 90, awayScore: 80, ...overrides };
}
function providerEvent(id = "fresh") {
  return { id, date: at.toISOString(), status: { type: { name: "STATUS_FINAL" } }, competitions: [{ competitors: [
    { homeAway: "home", score: "100", team: { id: "home", displayName: "Home" } },
    { homeAway: "away", score: "95", team: { id: "away", displayName: "Away" } },
  ] }] };
}

describe("ESPN sports history transport", () => {
  it("covers the preceding provider day for games starting just after UTC midnight", () => {
    assert.equal(toEspnDateRange(new Date("2026-12-01T00:30:00Z"), new Date("2026-12-02T12:00:00Z")), "20261130-20261202");
  });
  it("builds ranges from supported single-day requests and deduplicates events", async () => {
    const requested: string[] = [];
    stub(axios, "get", async (_url: string, options: any) => {
      requested.push(options.params.dates);
      assert.equal(options.params.limit, 1000);
      return { data: { events: [{ id: options.params.dates }, { id: "same-game" }] } };
    });
    const board = await fetchScoreboard({ ...league, dates: "20261201-20261203" });
    assert.deepEqual(requested.sort(), ["20261201", "20261202", "20261203"]);
    assert.equal(board?.events?.length, 4);
    assert.equal(board?.incomplete, false);
  });
  it("keeps successful days while explicitly marking a failed day incomplete", async () => {
    stub(axios, "get", async (_url: string, options: any) => {
      if (options.params.dates === "20261202") throw new Error("Provider unavailable");
      return { data: { events: [{ id: options.params.dates }] } };
    });
    const board = await fetchScoreboard({ ...league, dates: "20261201-20261203" });
    assert.equal(board?.events?.length, 2);
    assert.equal(board?.incomplete, true);
  });
  it("treats a missing events array as an unavailable provider, not an empty day", async () => {
    stub(axios, "get", async () => ({ data: { message: "Access denied" } }));
    assert.equal(await fetchScoreboard({ ...league, dates: "20261201" }), null);
    stub(axios, "get", async () => ({ data: { events: [] } }));
    assert.deepEqual((await fetchScoreboard({ ...league, dates: "20261201" }))?.events, []);
  });
  it("bounds concurrency and coalesces requests for the same day", async () => {
    let active = 0, maximum = 0, calls = 0;
    stub(axios, "get", async (_url: string, options: any) => {
      calls++; active++; maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 5)); active--;
      return { data: { events: [{ id: options.params.dates }] } };
    });
    await Promise.all([fetchScoreboard({ ...league, dates: "20261201-20261209" }), fetchScoreboard({ ...league, dates: "20261201-20261209" })]);
    assert.equal(calls, 9);
    assert.ok(maximum <= 6);
  });
  it("refuses invalid or unbounded windows before making provider requests", async () => {
    let calls = 0;
    stub(axios, "get", async () => { calls++; });
    for (const dates of ["20261203-20261201", "20260101-20261231", "20260231", "not-a-date"])
      assert.equal(await fetchScoreboard({ ...league, dates }), null);
    assert.equal(calls, 0);
  });
});

describe("retained sports API data", () => {
  beforeEach(() => {
    stub(SportRepo, "findLeaguesForPolling", async () => [league]);
    stub(SportRepo, "findTeamsByEspnIds", async () => []);
    stub(SportRepo, "findEventIdsByEspnIds", async () => []);
  });
  it("defaults to the previous seven days and seven upcoming days", async () => {
    let query: any;
    stub(SportRepo, "findFixtures", async (params: any) => { query = params; return []; });
    stub(SportRepo, "findLeaguesForPolling", async () => []);
    const now = Date.now();
    await SportSvc.getFixtures({});
    assert.ok(Math.abs(query.from.getTime() - (now - 7 * 86400_000)) < 1000);
    assert.ok(Math.abs(query.to.getTime() - (now + 7 * 86400_000)) < 1000);
    assert.equal(query.limit, 1000);
  });
  it("does not erase stored results when the live response is empty", async () => {
    stub(SportRepo, "findFixtures", async () => [fixture()]);
    stub(axios, "get", async () => ({ data: { events: [] } }));
    const result = await SportSvc.getFixtures(window);
    assert.deepEqual(result.items.map((f) => f.id), ["old"]);
    assert.equal(result.source, "database");
  });
  it("merges fresh data with retained results from a missing league", async () => {
    stub(SportRepo, "findFixtures", async () => [fixture()]);
    stub(SportRepo, "findLeaguesForPolling", async () => [league, { ...league, id: "other", espnSlug: "other" }]);
    stub(axios, "get", async (url: string) => {
      if (url.includes("/other/")) throw new Error("Missing league");
      return { data: { events: [providerEvent()] } };
    });
    const result = await SportSvc.getFixtures(window);
    assert.deepEqual(result.items.map((f) => f.espnId).sort(), ["fresh", "old"]);
  });
  it("updates a stored fixture instead of duplicating the provider game", async () => {
    stub(SportRepo, "findFixtures", async () => [fixture("local", { espnId: "fresh" })]);
    stub(SportRepo, "findEventIdsByEspnIds", async () => [{ id: "local", espnId: "fresh" }]);
    stub(axios, "get", async () => ({ data: { events: [providerEvent()] } }));
    const result = await SportSvc.getFixtures(window);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].id, "local");
    assert.equal(result.items[0].homeScore, 100);
  });
  it("keeps personal team filters on the database query", async () => {
    let query: any, providerCalls = 0;
    stub(SportRepo, "findFixtures", async (params: any) => { query = params; return []; });
    stub(axios, "get", async () => { providerCalls++; });
    await SportSvc.getFixtures({ ...window, teamIds: ["mine"] });
    assert.deepEqual(query.teamIds, ["mine"]);
    assert.equal(providerCalls, 0);
  });
  it("rejects excessive history windows before querying storage or the provider", async () => {
    let called = false, status = 0;
    stub(SportSvc, "getFixtures", async () => { called = true; });
    const res = { status: (value: number) => { status = value; return res; }, json: () => res };
    await SportCtrl.getFixtures({ query: { from: "2026-01-01T00:00:00Z", to: "2026-12-01T00:00:00Z" }, user: { id: "viewer" } } as any, res as any);
    assert.equal(status, 400);
    assert.equal(called, false);
  });
});

describe("sports historical ingestion", () => {
  it("does not announce recovered old results as new match-room activity", async () => {
    let messages = 0;
    stub(SportRepo, "findLeaguesForPolling", async () => [league]);
    stub(SportRepo, "hasActiveWindow", async () => false);
    stub(SportIngestionSvc, "syncLeague", async () => ({ changed: [{ eventId: "old", espnId: "old", gameDate: new Date(Date.now() - 3 * 86400_000), from: "SCHEDULED", to: "FINAL", score: "2-1" }], skipped: 0, incomplete: false }));
    stub(SportRoomSvc, "postMatchUpdate", async () => { messages++; });
    await SportPollingService.pollNow();
    assert.equal(messages, 0);
  });
  it("includes the retained week in manual/seed backfills", async () => {
    let dates = "";
    stub(SportIngestionSvc, "syncAllActiveLeagues", async (value: string) => { dates = value; return []; });
    const now = Date.now();
    await SportIngestionSvc.backfillUpcoming(14);
    assert.equal(dates, `${toEspnDate(new Date(now - 8 * 86400_000))}-${toEspnDate(new Date(now + 14 * 86400_000))}`);
    await assert.rejects(() => SportIngestionSvc.backfillUpcoming(500), /0–24/);
  });
  it("warms the week on first poll and uses current scoreboards afterward", async () => {
    const calls: Array<string | undefined> = [];
    stub(SportRepo, "findLeaguesForPolling", async () => [league]);
    stub(SportRepo, "hasActiveWindow", async () => true);
    stub(SportIngestionSvc, "syncLeague", async (_league: any, dates?: string) => { calls.push(dates); return { changed: [], skipped: 0, incomplete: false }; });
    await SportPollingService.pollNow();
    await SportPollingService.pollNow();
    assert.match(calls[0]!, /^\d{8}-\d{8}$/);
    assert.equal(calls[1], undefined);
  });
  it("retries a partial history warm-up instead of marking it complete", async () => {
    let now = Date.now();
    stub(Date, "now", () => now);
    const calls: Array<string | undefined> = [];
    stub(SportRepo, "findLeaguesForPolling", async () => [league]);
    stub(SportRepo, "hasActiveWindow", async () => true);
    stub(SportIngestionSvc, "syncLeague", async (_league: any, dates?: string) => { calls.push(dates); return { changed: [], skipped: 0, incomplete: true }; });
    await SportPollingService.pollNow();
    now += 5 * 60 * 1000;
    await SportPollingService.pollNow();
    assert.ok(calls.every((dates) => dates && /^\d{8}-\d{8}$/.test(dates)));
    assert.equal(calls.length, 2);
  });
});
