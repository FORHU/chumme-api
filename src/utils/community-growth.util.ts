import crypto from "crypto";
import { DateTime, IANAZone } from "luxon";
import { BadRequestError } from "./error.util";

export function hashInvite(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
export function newInviteToken() {
  return crypto.randomBytes(32).toString("base64url");
}

export function parseConversationClip(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new BadRequestError("Paste a full YouTube or TikTok video link");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    throw new BadRequestError("Use a secure YouTube or TikTok video link");
  const host = url.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "");
  if (["youtube.com", "youtu.be"].includes(host)) {
    const id =
      host === "youtu.be"
        ? url.pathname.slice(1)
        : url.searchParams.get("v") ||
          url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)\/?$/)?.[1];
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id))
      throw new BadRequestError(
        "Choose a YouTube video, not a channel or playlist",
      );
    return {
      platform: "YOUTUBE" as const,
      videoId: id,
      url: `https://www.youtube.com/watch?v=${id}`,
    };
  }
  if (host === "tiktok.com") {
    const match = url.pathname.match(
      /^\/@([A-Za-z0-9._]{1,32})\/video\/(\d{5,30})\/?$/,
    );
    if (match)
      return {
        platform: "TIKTOK" as const,
        videoId: match[2],
        url: `https://www.tiktok.com/@${match[1]}/video/${match[2]}`,
      };
  }
  throw new BadRequestError(
    "Paste the full YouTube or TikTok video URL. Expand shortened TikTok links first.",
  );
}

export function nextCommunityOccurrence(
  event: {
    startsAt: Date;
    durationMinutes: number;
    timeZone: string;
    weekly: boolean;
  },
  now = new Date(),
): Date | null {
  if (!IANAZone.isValidZone(event.timeZone))
    throw new BadRequestError("Choose a valid timezone, such as Asia/Manila");
  const start = DateTime.fromJSDate(event.startsAt, { zone: event.timeZone });
  if (!start.isValid) throw new BadRequestError("Choose a valid event time");
  const current = DateTime.fromJSDate(now, { zone: event.timeZone });
  if (!event.weekly)
    return start.plus({ minutes: event.durationMinutes }) > current
      ? start.toJSDate()
      : null;
  let weeks = Math.max(
    0,
    Math.floor(
      current.startOf("day").diff(start.startOf("day"), "days").days / 7,
    ),
  );
  let candidate = start.plus({ weeks });
  if (candidate.plus({ minutes: event.durationMinutes }) <= current)
    candidate = start.plus({ weeks: ++weeks });
  return candidate.toJSDate();
}

/** Interpret an organizer's wall clock in the event's named zone. */
export function communityLocalStart(local: string, timeZone: string): Date {
  if (!IANAZone.isValidZone(timeZone))
    throw new BadRequestError("Choose a valid timezone, such as Asia/Manila");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local))
    throw new BadRequestError("Use YYYY-MM-DDTHH:mm for the local start time");
  const date = DateTime.fromISO(local, { zone: timeZone });
  if (!date.isValid || date.toFormat("yyyy-MM-dd'T'HH:mm") !== local)
    throw new BadRequestError(
      "That local time does not exist in this timezone",
    );
  if (date.getPossibleOffsets().length > 1)
    throw new BadRequestError(
      "That local time occurs twice during a clock change. Choose another time.",
    );
  return date.toJSDate();
}

export function conversationRank(
  externalGrowth: number,
  uniqueVoices: number,
  voiceReplies: number,
) {
  const discovery = Math.min(10, Math.log1p(Math.max(0, externalGrowth)));
  return uniqueVoices > 0
    ? 100 +
        50 * Math.log1p(uniqueVoices) +
        15 * Math.log1p(Math.max(0, voiceReplies)) +
        discovery
    : discovery;
}
