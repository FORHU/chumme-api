import axios from "axios";
import { SocialPlatform } from "@prisma/client";
import { prisma } from "../../../utils/prisma";
import { BadRequestError } from "../../../utils/error.util";
import { parseConversationClip } from "../../../utils/community-growth.util";
import {
  PlatformConnector,
  GenericContentItem,
  IngestionManager,
} from "./platform.service";

const VIDEO_FIELDS =
  "id,title,video_description,share_url,cover_image_url,create_time,view_count,like_count,comment_count,share_count";
const unavailable = () =>
  Object.assign(
    new Error(
      "TikTok is unavailable or this creator needs to reconnect. Public video links can still be curated.",
    ),
    { statusCode: 503 },
  );

export class TikTokConnector implements PlatformConnector {
  platform = SocialPlatform.TIKTOK;

  static async request(
    path: string,
    accessToken: string,
    data?: unknown,
    fields?: string,
  ) {
    try {
      const response = await axios.request({
        method: data === undefined ? "GET" : "POST",
        url: `https://open.tiktokapis.com/v2/${path}/`,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        params: fields ? { fields } : undefined,
        data,
        timeout: 15_000,
        maxRedirects: 0,
        maxContentLength: 2 * 1024 * 1024,
      });
      if (response.data.error?.code && response.data.error.code !== "ok")
        throw unavailable();
      return response.data.data;
    } catch {
      throw unavailable();
    }
  }

  static async profile(accessToken: string) {
    const data = await this.request(
      "user/info",
      accessToken,
      undefined,
      "open_id,display_name,avatar_url",
    );
    if (!data?.user?.open_id) throw unavailable();
    return data.user as {
      open_id: string;
      display_name: string;
      avatar_url?: string;
    };
  }

  private async account(channelId: string) {
    const account = await prisma.sessionSocialAccount.findFirst({
      where: { platform: "tiktok", providerUserId: channelId },
      orderBy: { updatedAt: "desc" },
    });
    if (!account) throw unavailable();
    if (!account.expiresAt || account.expiresAt.getTime() > Date.now() + 60_000)
      return account;
    if (
      !account.refreshToken ||
      !process.env.TIKTOK_CLIENT_KEY ||
      !process.env.TIKTOK_CLIENT_SECRET
    )
      throw unavailable();
    return prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "SessionSocialAccount" WHERE "id" = ${account.id} FOR UPDATE`;
        const current = await tx.sessionSocialAccount.findUniqueOrThrow({
          where: { id: account.id },
        });
        if (
          current.expiresAt &&
          current.expiresAt.getTime() > Date.now() + 60_000
        )
          return current;
        try {
          const response = await axios.post(
            "https://open.tiktokapis.com/v2/oauth/token/",
            new URLSearchParams({
              client_key: process.env.TIKTOK_CLIENT_KEY!,
              client_secret: process.env.TIKTOK_CLIENT_SECRET!,
              grant_type: "refresh_token",
              refresh_token: current.refreshToken!,
            }).toString(),
            {
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              timeout: 15_000,
              maxRedirects: 0,
            },
          );
          const token = response.data;
          if (!token.access_token || token.open_id !== current.providerUserId)
            throw unavailable();
          return tx.sessionSocialAccount.update({
            where: { id: current.id },
            data: {
              accessToken: token.access_token,
              refreshToken: token.refresh_token || current.refreshToken,
              expiresAt: new Date(Date.now() + token.expires_in * 1000),
              scopes: token.scope || current.scopes,
            },
          });
        } catch {
          throw unavailable();
        }
      },
      { timeout: 25_000 },
    );
  }

  private map(
    video: any,
    author: GenericContentItem["author"],
  ): GenericContentItem {
    return {
      id: String(video.id),
      platform: this.platform,
      title: video.title || video.video_description || "TikTok video",
      description: video.video_description,
      url: video.share_url,
      thumbnailUrl: video.cover_image_url,
      crawledAt: new Date(),
      publishedAt: video.create_time
        ? new Date(video.create_time * 1000)
        : undefined,
      author,
      stats: {
        views: video.view_count,
        likes: video.like_count,
        comments: video.comment_count,
        shares: video.share_count,
      },
      metaData: {
        tiktok: {
          author,
          description: video.video_description,
          thumbnailUrl: video.cover_image_url,
          publishedAt: video.create_time,
        },
      },
    };
  }

  async save(item: GenericContentItem) {
    await prisma.socialFeedItem.upsert({
      where: { externalUrl: item.url },
      create: {
        externalUrl: item.url,
        videoId: item.id,
        title: item.title,
        socialPlatform: "TIKTOK",
        allowedCountries: [],
        blockedCountries: [],
        metaData: item.metaData,
        views: item.stats.views || 0,
        likes: item.stats.likes || 0,
        comments: item.stats.comments || 0,
      },
      update: {
        title: item.title,
        metaData: item.metaData,
        isDeleted: false,
        ...(item.stats.views != null ? { views: item.stats.views } : {}),
      },
    });
    return item;
  }

  async getContentDetails(
    contentId: string,
  ): Promise<GenericContentItem | null> {
    let input = contentId;
    if (!contentId.startsWith("https://")) {
      const row = await prisma.socialFeedItem.findFirst({
        where: {
          socialPlatform: "TIKTOK",
          videoId: contentId,
          isDeleted: false,
        },
        select: { externalUrl: true },
      });
      if (!row?.externalUrl)
        throw new BadRequestError(
          "Paste the full TikTok video URL to import this clip",
        );
      input = row.externalUrl;
    }
    const clip = parseConversationClip(input);
    if (clip.platform !== "TIKTOK")
      throw new BadRequestError("Choose a TikTok video link");
    try {
      const response = await axios.get("https://www.tiktok.com/oembed", {
        params: { url: clip.url },
        timeout: 15_000,
        maxRedirects: 0,
        maxContentLength: 256 * 1024,
      });
      const data = response.data;
      if (data.type !== "video" || data.provider_name !== "TikTok")
        throw unavailable();
      const handle = new URL(clip.url).pathname.split("/")[1].slice(1);
      return this.save({
        id: clip.videoId,
        platform: "TIKTOK",
        title: data.title || "TikTok video",
        url: clip.url,
        thumbnailUrl: data.thumbnail_url,
        crawledAt: new Date(),
        author: { id: handle, name: data.author_name || handle, handle },
        stats: {},
        metaData: {
          tiktok: {
            author: { id: handle, name: data.author_name || handle, handle },
            thumbnailUrl: data.thumbnail_url,
          },
        },
      });
    } catch (error: any) {
      if (error.statusCode) throw error;
      throw unavailable();
    }
  }

  async getChannelContent(channelId: string, limit = 20, pageToken?: string) {
    const account = await this.account(channelId);
    const profile = await TikTokConnector.profile(account.accessToken);
    const cursor = pageToken == null ? undefined : Number(pageToken);
    if (cursor != null && (!Number.isSafeInteger(cursor) || cursor < 0))
      throw new BadRequestError("Invalid TikTok page cursor");
    const data = await TikTokConnector.request(
      "video/list",
      account.accessToken,
      {
        max_count: Math.min(20, Math.max(1, limit)),
        ...(cursor != null ? { cursor } : {}),
      },
      VIDEO_FIELDS,
    );
    const author = {
      id: profile.open_id,
      name: profile.display_name,
      avatarUrl: profile.avatar_url,
    };
    const items: GenericContentItem[] = [];
    for (const video of data.videos || []) {
      const clip = parseConversationClip(video.share_url);
      if (clip.platform !== "TIKTOK" || clip.videoId !== String(video.id))
        continue;
      items.push(
        await this.save(this.map({ ...video, share_url: clip.url }, author)),
      );
    }
    return {
      items,
      ...(data.has_more && data.cursor != null
        ? { nextPageToken: String(data.cursor) }
        : {}),
    };
  }

  async searchContent(
    query: string,
    limit = 10,
    regionCode?: string,
  ): Promise<GenericContentItem[]> {
    if (!query.trim()) throw new BadRequestError("Enter a search term");
    const rows = await prisma.socialFeedItem.findMany({
      where: {
        socialPlatform: "TIKTOK",
        isDeleted: false,
        title: { contains: query.trim(), mode: "insensitive" },
        ...(regionCode
          ? {
              NOT: { blockedCountries: { has: regionCode } },
              OR: [
                { allowedCountries: { isEmpty: true } },
                { allowedCountries: { has: regionCode } },
              ],
            }
          : {}),
      },
      orderBy: [{ score: "desc" }, { createdAt: "desc" }],
      take: Math.min(50, Math.max(1, limit)),
    });
    return rows
      .filter((row) => row.externalUrl && row.videoId)
      .map((row) => {
        const meta = (row.metaData as any)?.tiktok || {};
        return {
          id: row.videoId!,
          platform: "TIKTOK",
          title: row.title || "TikTok video",
          url: row.externalUrl!,
          thumbnailUrl: meta.thumbnailUrl,
          crawledAt: row.createdAt,
          author: meta.author || { id: "tiktok", name: "TikTok creator" },
          stats: { views: row.views, likes: row.likes, comments: row.comments },
          metaData: row.metaData,
        };
      });
  }

  async getChannelMetadata(channelId: string) {
    const account = await this.account(channelId);
    return TikTokConnector.profile(account.accessToken);
  }
  async discoverMyProfile(accessToken: string) {
    return (await TikTokConnector.profile(accessToken)).open_id;
  }
}

IngestionManager.registerConnector(new TikTokConnector());
