import { prisma } from "../utils/prisma";
import CommunityGrowthSvc from "./community-growth.service";

export default class CommunityMetricsSvc {
  static async voiceSignals() {
    return prisma.$queryRaw<
      Array<{
        platform: string;
        videoId: string;
        contributors: bigint;
        replies: bigint;
      }>
    >`
      SELECT d."sourcePlatform"::text AS platform, d."sourceVideoId" AS "videoId", COUNT(DISTINCT m."authorId") AS contributors, COUNT(*) AS replies
      FROM "ClipDiscussion" d JOIN "ChummeCategory" c ON c."id" = d."categoryId"
      JOIN "RoomMessage" m ON m."parentMessageId" = d."rootMessageId"
      JOIN "File" f ON f."id" = m."voiceMessageId" JOIN "User" u ON u."id" = m."authorId"
      WHERE d.status = 'PUBLISHED' AND c.visibility = 'PUBLIC' AND NOT c."membershipRequired" AND c."deletedAt" IS NULL
        AND m."createdAt" >= NOW() - INTERVAL '7 days' AND m."authorId" <> d."authorId" AND NOT m."isSystem"
        AND NOT u."isDeleted" AND u.email NOT LIKE '%@chumme.local' AND NOT COALESCE(f."metaData" ? 'syntheticVoice', FALSE)
      GROUP BY d."sourcePlatform", d."sourceVideoId"
    `;
  }

  static async dashboard(categoryId: string, userId: string) {
    await CommunityGrowthSvc.owner(categoryId, userId);
    const [rows, joins, opens, accepted, pending] = await Promise.all([
      prisma.$queryRaw<
        Array<{
          voiceMessages: bigint;
          voiceReplies: bigint;
          contributors: bigint;
          previousContributors: bigint;
          returningContributors: bigint;
          aiVoiceMessages: bigint;
        }>
      >`
        WITH voices AS (
          SELECT m."authorId", m."createdAt", m."parentMessageId", COALESCE(f."metaData" ? 'syntheticVoice', FALSE) AS ai
          FROM "RoomMessage" m JOIN "ChummeSubCategory" s ON s.id = m."chummeSubCategoryId"
          JOIN "File" f ON f.id = m."voiceMessageId" JOIN "User" u ON u.id = m."authorId"
          WHERE s."chummeCategoryId" = ${categoryId} AND s."deletedAt" IS NULL AND m."createdAt" >= NOW() - INTERVAL '14 days'
            AND NOT m."isSystem" AND m."authorId" <> ${userId} AND NOT u."isDeleted" AND u.email NOT LIKE '%@chumme.local'
        ), previous AS (SELECT DISTINCT "authorId" FROM voices WHERE NOT ai AND "createdAt" < NOW() - INTERVAL '7 days')
        SELECT COUNT(*) FILTER (WHERE NOT ai AND "createdAt" >= NOW() - INTERVAL '7 days') AS "voiceMessages",
          COUNT(*) FILTER (WHERE NOT ai AND "createdAt" >= NOW() - INTERVAL '7 days' AND "parentMessageId" IS NOT NULL) AS "voiceReplies",
          COUNT(DISTINCT "authorId") FILTER (WHERE NOT ai AND "createdAt" >= NOW() - INTERVAL '7 days') AS contributors,
          (SELECT COUNT(*) FROM previous) AS "previousContributors",
          COUNT(DISTINCT "authorId") FILTER (WHERE NOT ai AND "createdAt" >= NOW() - INTERVAL '7 days' AND "authorId" IN (SELECT "authorId" FROM previous)) AS "returningContributors",
          COUNT(*) FILTER (WHERE ai AND "createdAt" >= NOW() - INTERVAL '7 days') AS "aiVoiceMessages" FROM voices
      `,
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*) FROM (
          SELECT m."userId", MIN(m."joinedAt") AS first_join FROM "RoomUserChat" m
          JOIN "ChummeSubCategory" s ON s.id = m."chummeSubCategoryId" JOIN "User" u ON u.id = m."userId"
          WHERE s."chummeCategoryId" = ${categoryId} AND m."userId" <> ${userId} AND NOT u."isDeleted" AND u.email NOT LIKE '%@chumme.local'
          GROUP BY m."userId" HAVING MIN(m."joinedAt") >= NOW() - INTERVAL '7 days'
        ) joined
      `,
      prisma.circleInviteVisit.count({
        where: {
          invite: { categoryId },
          openedAt: { gte: new Date(Date.now() - 7 * 86400_000) },
        },
      }),
      prisma.circleInviteVisit.count({
        where: {
          invite: { categoryId },
          openedAt: { gte: new Date(Date.now() - 7 * 86400_000) },
          acceptedAt: { not: null },
        },
      }),
      prisma.circleJoinRequest.count({
        where: { categoryId, status: "PENDING" },
      }),
    ]);
    const row = rows[0];
    const previous = Number(row?.previousContributors || 0);
    const returning = Number(row?.returningContributors || 0);
    return {
      periodDays: 7,
      voiceMessages: Number(row?.voiceMessages || 0),
      voiceReplies: Number(row?.voiceReplies || 0),
      contributors: Number(row?.contributors || 0),
      previousContributors: previous,
      returningContributors: returning,
      retentionPercent: previous
        ? Math.round((returning / previous) * 100)
        : null,
      aiVoiceMessages: Number(row?.aiVoiceMessages || 0),
      newMembers: Number(joins[0]?.count || 0),
      inviteOpens: opens,
      inviteConversions: accepted,
      inviteConversionPercent: opens
        ? Math.round((accepted / opens) * 100)
        : null,
      pendingRequests: pending,
    };
  }
}
