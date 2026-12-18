import { Request, Response } from "express";
import Joi from "joi";
import CommunityGrowthSvc from "../services/community-growth.service";
import CommunityMetricsSvc from "../services/community-metrics.service";
import TikTokConnectionSvc from "../services/tiktok-connection.service";
import { TikTokConnector } from "../services/net-communities/connectors/tiktok-connector.service";
import { YouTubeConnector } from "../services/net-communities/connectors/youtube-connector.service";
import {
  parseConversationClip,
  communityLocalStart,
} from "../utils/community-growth.util";
import { prisma } from "../utils/prisma";
import ChummeSubCategorySvc from "../services/chumme-subcategory.service";
import logger from "../utils/logger";

async function broadcastAfterSave(work: () => Promise<void>) {
  try {
    await work();
  } catch {
    logger.warn(
      "[Community] Saved content; live broadcast unavailable. Clients can refresh history.",
    );
  }
}

const invite = Joi.object({
  label: Joi.string().trim().min(1).max(100).required(),
  expiresInDays: Joi.number().integer().min(1).max(90).default(7),
  maxUses: Joi.number().integer().min(1).max(10000).optional(),
});
const settings = Joi.object({
  rules: Joi.string().trim().max(4000).allow("").default(""),
  questions: Joi.array()
    .max(3)
    .items(Joi.string().trim().min(1).max(300))
    .default([]),
  requireApproval: Joi.boolean().required(),
  sourceCommunityUrl: Joi.string()
    .uri({ scheme: ["https"] })
    .max(2048)
    .allow("")
    .optional(),
});
const joining = Joi.object({
  answers: Joi.array().max(3).items(Joi.string().trim().max(1000)).default([]),
  acceptRules: Joi.boolean().valid(true).required(),
  inviteToken: Joi.string()
    .pattern(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  accessCode: Joi.string().trim().max(32).optional(),
});
const discussion = Joi.object({
  sourceUrl: Joi.string()
    .uri({ scheme: ["https"] })
    .max(2048)
    .required(),
  title: Joi.string().trim().min(1).max(160).required(),
  question: Joi.string().trim().min(5).max(1000).required(),
  participationGoal: Joi.number().integer().min(1).max(10000).default(10),
  hostIntroFileId: Joi.string().uuid().optional(),
  hostIntroDuration: Joi.number().positive().max(30.5).optional(),
});
const event = Joi.object({
  title: Joi.string().trim().min(1).max(160).required(),
  agenda: Joi.string().trim().max(2000).default(""),
  startsAt: Joi.date().iso().optional(),
  startsAtLocal: Joi.string().max(16).optional(),
  durationMinutes: Joi.number().integer().min(5).max(180).default(30),
  timeZone: Joi.string().max(100).default("UTC"),
  weekly: Joi.boolean().default(false),
}).xor("startsAt", "startsAtLocal");

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ]!,
  );

export function communityAction(
  action: (req: Request, value: any) => Promise<unknown>,
  schema?: Joi.ObjectSchema,
) {
  return async (req: Request, res: Response) => {
    const { value, error } = schema
      ? schema.validate(req.body)
      : { value: req.body, error: null };
    if (error) return res.status(400).json({ message: error.message });
    try {
      return res.json(await action(req, value));
    } catch (error: any) {
      const status = error.statusCode || 500;
      return res.status(status).json({
        message:
          status < 500 || status === 503
            ? error.message
            : "Couldn’t load or update this community. Please try again.",
      });
    }
  };
}

export default class CommunityGrowthCtrl {
  static home = communityAction((req) =>
    CommunityGrowthSvc.home(
      req.params.id,
      req.user.id,
      typeof req.query.inviteToken === "string"
        ? req.query.inviteToken
        : undefined,
    ),
  );
  static settings = communityAction(async (req, input) => {
    const updated = await CommunityGrowthSvc.settings(
      req.params.id,
      req.user.id,
      input,
    );
    await broadcastAfterSave(async () => {
      const { io } = await import("../app");
      io.emit("category_updated", { id: req.params.id });
    });
    return updated;
  }, settings);
  static invite = communityAction(
    (req, input) =>
      CommunityGrowthSvc.createInvite(req.params.id, req.user.id, input),
    invite,
  );
  static invites = communityAction((req) =>
    CommunityGrowthSvc.invites(req.params.id, req.user.id),
  );
  static revoke = communityAction(async (req) => {
    await CommunityGrowthSvc.revokeInvite(
      req.params.id,
      req.user.id,
      req.params.inviteId,
    );
    return { revoked: true };
  });
  static preview = communityAction((req) =>
    CommunityGrowthSvc.previewInvite(req.params.token, req.user.id),
  );
  static join = communityAction(
    (req, input) => CommunityGrowthSvc.join(req.params.id, req.user.id, input),
    joining,
  );
  static requests = communityAction((req) =>
    CommunityGrowthSvc.requests(req.params.id, req.user.id),
  );
  static review = communityAction(
    (req, input) =>
      CommunityGrowthSvc.review(
        req.params.id,
        req.user.id,
        req.params.requestId,
        input.approve,
      ),
    Joi.object({ approve: Joi.boolean().required() }),
  );
  static createDiscussion = communityAction(
    (req, input) =>
      CommunityGrowthSvc.createDiscussion(req.params.id, req.user.id, input),
    discussion,
  );
  static editDiscussion = communityAction(
    (req, input) =>
      CommunityGrowthSvc.updateDiscussion(
        req.params.id,
        req.user.id,
        req.params.discussionId,
        input,
      ),
    discussion,
  );
  static publish = communityAction(async (req) => {
    const published = await CommunityGrowthSvc.publish(
      req.params.id,
      req.user.id,
      req.params.discussionId,
    );
    await broadcastAfterSave(async () => {
      const messages = await prisma.roomMessage.findMany({
        where: {
          OR: [
            { id: published.rootMessageId! },
            { parentMessageId: published.rootMessageId! },
          ],
        },
        include: {
          author: {
            select: {
              id: true,
              name: true,
              username: true,
              avatar: { select: { fileUrl: true } },
            },
          },
          voiceMessage: true,
        },
        orderBy: { createdAt: "asc" },
        take: 2,
      });
      const { io } = await import("../app");
      for (const message of messages)
        io.to(published.roomId).emit("send_message_to_room", {
          ...(await ChummeSubCategorySvc.mapMessageWithSignedUrl(message)),
          room_id: published.roomId,
        });
    });
    return published;
  });
  static archive = communityAction(async (req) => {
    await CommunityGrowthSvc.archive(
      req.params.id,
      req.user.id,
      req.params.discussionId,
    );
    return { archived: true };
  });
  static thread = communityAction((req) =>
    CommunityGrowthSvc.discussionThread(
      req.params.id,
      req.user.id,
      req.params.discussionId,
      typeof req.query.before === "string" ? req.query.before : undefined,
    ),
  );
  static reply = communityAction(
    async (req, input) => {
      const message = await CommunityGrowthSvc.reply(
        req.params.id,
        req.user.id,
        req.params.discussionId,
        input,
      );
      await broadcastAfterSave(async () => {
        const { io } = await import("../app");
        io.to(message.chummeSubCategoryId).emit("send_message_to_room", {
          ...message,
          room_id: message.chummeSubCategoryId,
        });
      });
      return message;
    },
    Joi.object({
      fileId: Joi.string().uuid().required(),
      duration: Joi.number().positive().max(30.5).required(),
      waveform: Joi.array()
        .max(200)
        .items(Joi.number().min(0).max(1))
        .optional(),
    }),
  );
  static event = communityAction((req, input) => {
    const { startsAtLocal, ...eventInput } = input;
    return CommunityGrowthSvc.createEvent(req.params.id, req.user.id, {
      ...eventInput,
      startsAt: startsAtLocal
        ? communityLocalStart(startsAtLocal, input.timeZone)
        : input.startsAt,
    });
  }, event);
  static cancelEvent = communityAction(async (req) => {
    await CommunityGrowthSvc.cancelEvent(
      req.params.id,
      req.user.id,
      req.params.eventId,
    );
    return { cancelled: true };
  });
  static rsvp = communityAction(
    (req, input) =>
      CommunityGrowthSvc.rsvp(
        req.params.id,
        req.user.id,
        req.params.eventId,
        input.going,
      ),
    Joi.object({ going: Joi.boolean().required() }),
  );
  static metrics = communityAction((req) =>
    CommunityMetricsSvc.dashboard(req.params.id, req.user.id),
  );
  static startTikTok = communityAction((req) =>
    TikTokConnectionSvc.start(req.user.id, req.params.id),
  );
  static syncTikTok = communityAction(
    (req, input) => TikTokConnectionSvc.sync(req.user.id, input.pageToken),
    Joi.object({ pageToken: Joi.string().pattern(/^\d+$/).optional() }),
  );
  static searchClips = communityAction(async (req) => {
    const query = Joi.object({
      query: Joi.string().trim().min(2).max(100).required(),
      platform: Joi.string().valid("YOUTUBE", "TIKTOK").required(),
    }).validate(req.query);
    if (query.error)
      throw Object.assign(new Error(query.error.message), { statusCode: 400 });
    return {
      items:
        query.value.platform === "TIKTOK"
          ? await new TikTokConnector().searchContent(query.value.query, 20)
          : await new YouTubeConnector().searchContent(query.value.query, 20),
    };
  });
  static importClip = communityAction(
    async (_req, input) => {
      const clip = parseConversationClip(input.url);
      if (clip.platform === "TIKTOK")
        return new TikTokConnector().getContentDetails(clip.url);
      return { id: clip.videoId, platform: clip.platform, url: clip.url };
    },
    Joi.object({
      url: Joi.string()
        .uri({ scheme: ["https"] })
        .max(2048)
        .required(),
    }),
  );

  static async landing(req: Request, res: Response) {
    try {
      const preview = await CommunityGrowthSvc.previewInvite(req.params.token);
      const appUrl = `chumme://circle-invite/${req.params.token}`;
      const download = process.env.CHUMME_APP_DOWNLOAD_URL;
      res.set({
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      });
      return res
        .type("html")
        .send(
          `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Join ${escapeHtml(preview.name)} on Chumme</title></head><body><main><h1>${escapeHtml(preview.name)}</h1><p>You’re invited to a community built around voice conversations.</p><p><a href="${escapeHtml(appUrl)}">Open invitation in Chumme</a></p>${download?.startsWith("https://") ? `<p><a href="${escapeHtml(download)}">Get Chumme</a></p>` : ""}<p>After installing, reopen this invitation to join.</p></main></body></html>`,
        );
    } catch {
      return res
        .status(404)
        .type("html")
        .send(
          "This invitation is unavailable or expired. Ask the community owner for a new link.",
        );
    }
  }

  static async authorizeTikTok(req: Request, res: Response) {
    try {
      const ticket =
        typeof req.query.ticket === "string" ? req.query.ticket : "";
      const url = TikTokConnectionSvc.authorize(ticket);
      res.cookie("chumme_tiktok_state", ticket, {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        maxAge: 10 * 60_000,
        path: "/api/v1/community/tiktok",
      });
      return res.redirect(url);
    } catch {
      return res
        .status(400)
        .send("This connection link expired. Start again from Chumme.");
    }
  }

  static async callbackTikTok(req: Request, res: Response) {
    const cookie =
      (req.headers.cookie || "")
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith("chumme_tiktok_state="))
        ?.slice("chumme_tiktok_state=".length) || "";
    res.clearCookie("chumme_tiktok_state", {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/api/v1/community/tiktok",
    });
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    try {
      const { code, state } = Joi.attempt(
        req.query,
        Joi.object({
          code: Joi.string().max(4096).required(),
          state: Joi.string().max(4096).required(),
        }).unknown(true),
      );
      const result = await TikTokConnectionSvc.complete(
        code,
        state,
        decodeURIComponent(cookie),
      );
      return res
        .type("html")
        .send(
          `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>TikTok connected</title></head><body><h1>TikTok connected</h1><p><a href="chumme://circle/${encodeURIComponent(result.categoryId)}">Return to your Chumme community</a></p></body></html>`,
        );
    } catch {
      return res
        .status(400)
        .send("TikTok was not connected. Return to Chumme and try again.");
    }
  }
}
