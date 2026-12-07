import axios from "axios";
import logger from "./logger";
import CacheUtil from "./cache.util";

/**
 * Thin client for ESPN's public scoreboard API.
 *
 * HOST MATTERS. Verified 2026-09-07:
 *
 *   site.web.api.espn.com  → 200, keyless, whole scoreboard in one call   ← this
 *   site.api.espn.com      → 403 on the identical path
 *   sports.core.api...     → 200 but reference-style: ~5-6 requests per fixture
 *   www.espn.com / .ph     → 202 bot interstitial, no content
 *
 * The `.web` is the entire difference. Do not "simplify" the host.
 *
 * These endpoints are undocumented and unsupported. Everything below treats the
 * response as untrusted shape — missing fields are normal, not exceptional.
 */
const BASE = "https://site.web.api.espn.com/apis/site/v2/sports";

const TIMEOUT_MS = 10_000;

/** ESPN serves a bot interstitial to unrecognised clients on some hosts. */
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0 Safari/537.36";

/**
 * Only the fields we actually read. ESPN sends far more; declaring the whole
 * payload would be a maintenance burden for no benefit, and every field here is
 * optional because an undocumented API is free to drop any of them.
 */
export interface EspnTeam {
  id?: string;
  name?: string;
  displayName?: string;
  shortDisplayName?: string;
  abbreviation?: string;
  color?: string;
  alternateColor?: string;
  logo?: string;
  venue?: { fullName?: string };
}

export interface EspnCompetitor {
  id?: string;
  homeAway?: "home" | "away";
  score?: string | number;
  team?: EspnTeam;
}

export interface EspnCompetition {
  id?: string;
  date?: string;
  venue?: { fullName?: string };
  broadcasts?: { names?: string[] }[];
  odds?: { details?: string; overUnder?: number | string }[];
  competitors?: EspnCompetitor[];
  status?: EspnStatus;
}

export interface EspnStatus {
  period?: number;
  displayClock?: string;
  type?: { name?: string; detail?: string; shortDetail?: string };
}

export interface EspnEvent {
  id?: string;
  date?: string;
  name?: string;
  shortName?: string;
  status?: EspnStatus;
  competitions?: EspnCompetition[];
}

export interface EspnScoreboard {
  events?: EspnEvent[];
  leagues?: { id?: string; name?: string; slug?: string }[];
  /** Some requested days could not be fetched. Never interpret them as empty. */
  incomplete?: boolean;
}

const inFlight = new Map<string, Promise<EspnScoreboard | null>>();
const waiting: Array<() => void> = [];
let activeRequests = 0;
const MAX_REQUESTS = 6;

async function withRequestSlot<T>(request: () => Promise<T>): Promise<T> {
  if (activeRequests >= MAX_REQUESTS)
    await new Promise<void>((resolve) => waiting.push(resolve));
  else activeRequests++;
  try {
    return await request();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else activeRequests--;
  }
}

function requestedDays(dates: string): string[] {
  const match = /^(\d{8})(?:-(\d{8}))?$/.exec(dates);
  if (!match) throw new Error("Invalid scoreboard date window");
  const date = (value: string) => {
    const result = new Date(
      `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T00:00:00Z`,
    );
    if (!Number.isFinite(result.getTime()) || toEspnDate(result) !== value)
      throw new Error("Invalid scoreboard day");
    return result;
  };
  const from = date(match[1]),
    to = date(match[2] || match[1]);
  const count = (to.getTime() - from.getTime()) / 86400_000 + 1;
  if (count < 1 || count > 33)
    throw new Error("Scoreboard windows must contain 1–33 calendar days");
  return Array.from({ length: count }, (_, i) =>
    toEspnDate(new Date(from.getTime() + i * 86400_000)),
  );
}

async function fetchDay(params: {
  espnSport: string;
  espnSlug: string;
  dates?: string;
}): Promise<EspnScoreboard | null> {
  const key = `sports:scoreboard:v2:${params.espnSport}:${params.espnSlug}:${params.dates || "current"}`;
  const cached = await CacheUtil.get<EspnScoreboard>(key);
  if (cached && Array.isArray(cached.events)) return cached;
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = withRequestSlot(async () => {
    try {
      const response = await axios.get<EspnScoreboard>(
        `${BASE}/${params.espnSport}/${params.espnSlug}/scoreboard`,
        {
          timeout: TIMEOUT_MS,
          headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
          params: {
            ...(params.dates ? { dates: params.dates } : {}),
            limit: 1000,
          },
          validateStatus: (s) => s === 200,
        },
      );
      if (!response.data || !Array.isArray(response.data.events)) {
        logger.warn(
          `[ESPN] ${params.espnSport}/${params.espnSlug}: unusable scoreboard body`,
        );
        return null;
      }
      // ESPN uses the league's calendar day; yesterday can still contain a live
      // overnight game. Refresh both days as frequently as today's scoreboard.
      const yesterday = toEspnDate(new Date(Date.now() - 86400_000));
      const ttl =
        !params.dates ||
        params.dates === yesterday ||
        params.dates === toEspnDate(new Date())
          ? 25
          : 300;
      await CacheUtil.set(key, response.data, ttl);
      return response.data;
    } catch (error: any) {
      logger.warn(
        `[ESPN] ${params.espnSport}/${params.espnSlug} ${params.dates || "current"} fetch failed: ${error?.response?.status ?? ""} ${error?.message ?? error}`,
      );
      return null;
    }
  });
  inFlight.set(key, request);
  try {
    return await request;
  } finally {
    inFlight.delete(key);
  }
}

/**
 * Fetches one league's scoreboard.
 *
 * `dates` accepts `YYYYMMDD` for a single day or `YYYYMMDD-YYYYMMDD` for
 * a range expanded locally into individual requests. Omitting it returns ESPN's current window,
 * which is what a live-score poll wants.
 *
 * Returns null rather than throwing: a poller must survive a bad response from
 * one league without taking down the tick for every other league.
 */
export async function fetchScoreboard(params: {
  espnSport: string;
  espnSlug: string;
  dates?: string;
}): Promise<EspnScoreboard | null> {
  try {
    if (!params.dates) return fetchDay(params);
    // Verified 2026-12-07: this host accepts individual dates but NBA date
    // ranges return HTTP 400. Build the window from supported daily requests.
    const days = requestedDays(params.dates);
    const boards = await Promise.all(
      days.map((dates) => fetchDay({ ...params, dates })),
    );
    const usable = boards.filter(
      (board): board is EspnScoreboard => board !== null,
    );
    if (!usable.length) return null;
    const events = new Map<string, EspnEvent>();
    for (const board of usable)
      for (const event of board.events!) {
        if (event?.id) events.set(event.id, event);
      }
    return {
      events: [...events.values()],
      leagues: usable[0].leagues,
      incomplete: usable.length !== days.length,
    };
  } catch (error: any) {
    logger.warn(
      `[ESPN] ${params.espnSport}/${params.espnSlug} fetch failed: ` +
        `${error?.response?.status ?? ""} ${error?.message ?? error}`,
    );
    return null;
  }
}

/** `YYYYMMDD`, in UTC — the format ESPN's `dates` parameter expects. */
export function toEspnDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

export function toEspnDateRange(from: Date, to: Date): string {
  // A league's scoreboard date can precede a game's UTC date (NBA overnight
  // games). Include the preceding calendar day; callers filter exact instants.
  return `${toEspnDate(new Date(from.getTime() - 86400_000))}-${toEspnDate(to)}`;
}
