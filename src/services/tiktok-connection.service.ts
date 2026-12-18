import axios from "axios";
import jwt, { JwtPayload } from "jsonwebtoken";
import crypto from "crypto";
import { prisma } from "../utils/prisma";
import { BadRequestError, ForbiddenError } from "../utils/error.util";
import { TikTokConnector } from "./net-communities/connectors/tiktok-connector.service";
import CommunityGrowthSvc from "./community-growth.service";

export default class TikTokConnectionSvc {
  static config() {
    const key = process.env.TIKTOK_CLIENT_KEY;
    const secret = process.env.TIKTOK_CLIENT_SECRET;
    const redirect = process.env.TIKTOK_REDIRECT_URI;
    if (
      !key ||
      !secret ||
      !redirect ||
      !process.env.ACCESS_TOKEN_SECRET ||
      !redirect.startsWith("https://")
    )
      throw Object.assign(
        new Error(
          "TikTok connection is currently unavailable. Paste a public video link instead.",
        ),
        { statusCode: 503 },
      );
    return {
      key,
      secret,
      redirect,
      signingKey: process.env.ACCESS_TOKEN_SECRET,
    };
  }

  static async start(userId: string, categoryId: string) {
    await CommunityGrowthSvc.owner(categoryId, userId);
    const config = this.config();
    const ticket = jwt.sign(
      {
        userId,
        categoryId,
        nonce: crypto.randomBytes(24).toString("base64url"),
      },
      config.signingKey,
      { expiresIn: "10m", audience: "tiktok-link" },
    );
    const url = new URL("./authorize", config.redirect);
    url.searchParams.set("ticket", ticket);
    return { url: url.toString() };
  }

  static verify(ticket: string) {
    const value = jwt.verify(ticket, this.config().signingKey, {
      audience: "tiktok-link",
      algorithms: ["HS256"],
    }) as JwtPayload;
    if (
      typeof value.userId !== "string" ||
      typeof value.categoryId !== "string" ||
      typeof value.nonce !== "string"
    )
      throw new ForbiddenError(
        "TikTok connection request expired. Start again from Chumme.",
      );
    return value as JwtPayload & { userId: string; categoryId: string };
  }

  static authorize(ticket: string) {
    this.verify(ticket);
    const config = this.config();
    const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
    url.search = new URLSearchParams({
      client_key: config.key,
      response_type: "code",
      scope: "user.info.basic,video.list",
      redirect_uri: config.redirect,
      state: ticket,
    }).toString();
    return url.toString();
  }

  static async complete(code: string, state: string, cookie: string) {
    const expected = Buffer.from(cookie);
    const received = Buffer.from(state);
    if (
      !cookie ||
      expected.length !== received.length ||
      !crypto.timingSafeEqual(expected, received)
    )
      throw new ForbiddenError(
        "TikTok connection request expired. Start again from Chumme.",
      );
    const identity = this.verify(state);
    await CommunityGrowthSvc.owner(identity.categoryId, identity.userId);
    const config = this.config();
    let token: any;
    try {
      const response = await axios.post(
        "https://open.tiktokapis.com/v2/oauth/token/",
        new URLSearchParams({
          client_key: config.key,
          client_secret: config.secret,
          grant_type: "authorization_code",
          code,
          redirect_uri: config.redirect,
        }).toString(),
        {
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          timeout: 15_000,
          maxRedirects: 0,
        },
      );
      token = response.data;
      if (
        !token.access_token ||
        !token.refresh_token ||
        !token.open_id ||
        !Number.isFinite(token.expires_in)
      )
        throw new Error();
    } catch {
      throw Object.assign(
        new Error("TikTok did not complete the connection. Please try again."),
        { statusCode: 503 },
      );
    }
    if (
      !String(token.scope || "")
        .split(/[,\s]+/)
        .includes("video.list")
    )
      throw new BadRequestError(
        "Allow access to your public videos to connect this creator account",
      );
    const profile = await TikTokConnector.profile(token.access_token);
    if (profile.open_id !== token.open_id)
      throw new ForbiddenError("TikTok account could not be verified");
    await prisma.sessionSocialAccount.upsert({
      where: {
        userId_platform: { userId: identity.userId, platform: "tiktok" },
      },
      create: {
        userId: identity.userId,
        platform: "tiktok",
        providerUserId: token.open_id,
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: new Date(Date.now() + token.expires_in * 1000),
        scopes: token.scope,
        avatarUrl: profile.avatar_url,
      },
      update: {
        providerUserId: token.open_id,
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: new Date(Date.now() + token.expires_in * 1000),
        scopes: token.scope,
        avatarUrl: profile.avatar_url,
      },
    });
    return { categoryId: identity.categoryId };
  }

  static async sync(userId: string, pageToken?: string) {
    const account = await prisma.sessionSocialAccount.findUnique({
      where: { userId_platform: { userId, platform: "tiktok" } },
      select: { providerUserId: true },
    });
    if (!account)
      throw new BadRequestError("Connect your TikTok creator account first");
    return new TikTokConnector().getChannelContent(
      account.providerUserId,
      20,
      pageToken,
    );
  }
}
