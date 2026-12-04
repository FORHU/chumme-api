import { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import CircleAccessSvc from "./circle-access.service";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from "../utils/error.util";
import {
  hashInvite,
  newInviteToken,
  nextCommunityOccurrence,
  parseConversationClip,
} from "../utils/community-growth.util";
import RoomMediaPolicySvc from "./room-media-policy.service";
import S3Util from "../utils/s3.util";
import CacheUtil from "../utils/cache.util";
import ChummeSubCategorySvc from "./chumme-subcategory.service";
import RoomUserChatRepo from "../repositories/room-user-chat.repository";
import RoomMessageSvc from "./room-message.service";

type Tx = Prisma.TransactionClient;
export const inviteIsActive = (
  invite: {
    expiresAt: Date;
    revokedAt: Date | null;
    uses: number;
    maxUses: number | null;
  },
  now = new Date(),
) =>
  !invite.revokedAt &&
  invite.expiresAt > now &&
  (invite.maxUses == null || invite.uses < invite.maxUses);

export default class CommunityGrowthSvc {
  static async category(categoryId: string) {
    const category = await prisma.chummeCategory.findFirst({
      where: { id: categoryId, deletedAt: null },
    });
    if (!category) throw new NotFoundError("Community not found");
    return category;
  }

  static async owner(categoryId: string, userId: string) {
    const category = await this.category(categoryId);
    if (category.ownerId !== userId)
      throw new ForbiddenError("Only the community owner can manage this");
    return category;
  }

  static async tokenInvite(token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new NotFoundError("Invitation not found or expired");
    const invite = await prisma.circleInvite.findUnique({
      where: { tokenHash: hashInvite(token) },
    });
    if (!invite || !inviteIsActive(invite))
      throw new NotFoundError("Invitation not found or expired");
    return invite;
  }

  static async createInvite(
    categoryId: string,
    userId: string,
    input: { label: string; expiresInDays: number; maxUses?: number },
  ) {
    await this.owner(categoryId, userId);
    const token = newInviteToken();
    const invite = await prisma.circleInvite.create({
      data: {
        categoryId,
        createdById: userId,
        tokenHash: hashInvite(token),
        label: input.label,
        maxUses: input.maxUses,
        expiresAt: new Date(Date.now() + input.expiresInDays * 86400_000),
      },
    });
    const base = (process.env.PUBLIC_API_URL || "").replace(/\/$/, "");
    return {
      id: invite.id,
      label: invite.label,
      expiresAt: invite.expiresAt,
      token,
      appUrl: `chumme://circle-invite/${token}`,
      shareUrl: base
        ? `${base}/api/v1/community/join/${token}`
        : `chumme://circle-invite/${token}`,
    };
  }

  static async invites(categoryId: string, userId: string) {
    await this.owner(categoryId, userId);
    const rows = await prisma.circleInvite.findMany({
      where: { categoryId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        label: true,
        expiresAt: true,
        uses: true,
        maxUses: true,
        revokedAt: true,
        _count: { select: { visits: true } },
      },
    });
    return rows.map(({ _count, ...row }) => ({ ...row, opens: _count.visits }));
  }

  static async revokeInvite(
    categoryId: string,
    userId: string,
    inviteId: string,
  ) {
    await this.owner(categoryId, userId);
    await prisma.circleInvite.updateMany({
      where: { id: inviteId, categoryId },
      data: { revokedAt: new Date() },
    });
  }

  static async previewInvite(token: string, userId?: string) {
    const invite = await this.tokenInvite(token);
    const category = await this.category(invite.categoryId);
    if (userId)
      await prisma.circleInviteVisit.upsert({
        where: { inviteId_userId: { inviteId: invite.id, userId } },
        create: { inviteId: invite.id, userId },
        update: {},
      });
    return {
      categoryId: category.id,
      name: category.name,
      label: invite.label,
      rules: category.communityRules,
      questions: category.membershipQuestions,
      requiresApproval: category.membershipApproval,
      expiresAt: invite.expiresAt,
    };
  }

  static async settings(
    categoryId: string,
    userId: string,
    input: {
      rules: string;
      questions: string[];
      requireApproval: boolean;
      sourceCommunityUrl?: string;
    },
  ) {
    await this.owner(categoryId, userId);
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ChummeCategory" WHERE "id" = ${categoryId} FOR UPDATE`;
      const required =
        input.requireApproval ||
        input.questions.length > 0 ||
        input.rules.trim().length > 0;
      if (required) {
        // Existing members keep their access when an owner introduces onboarding.
        await tx.$executeRaw`
          INSERT INTO "ChummeCategoryAccess" ("id", "chummeCategoryId", "userId", "grantedById", "createdAt")
          SELECT md5(${categoryId} || ':' || m."userId"), ${categoryId}, m."userId", ${userId}, NOW()
          FROM "RoomUserChat" m JOIN "ChummeSubCategory" s ON s."id" = m."chummeSubCategoryId"
          WHERE s."chummeCategoryId" = ${categoryId} AND s."deletedAt" IS NULL
          GROUP BY m."userId" ON CONFLICT ("chummeCategoryId", "userId") DO NOTHING
        `;
      }
      const category = await tx.chummeCategory.update({
        where: { id: categoryId },
        data: {
          communityRules: input.rules.trim() || null,
          membershipQuestions: input.questions,
          membershipApproval: input.requireApproval,
          membershipRequired: required,
          sourceCommunityUrl: input.sourceCommunityUrl || null,
        },
      });
      return {
        rules: category.communityRules,
        questions: category.membershipQuestions,
        requireApproval: category.membershipApproval,
      };
    });
  }

  private static async grantAndJoin(
    tx: Tx,
    categoryId: string,
    userId: string,
    ownerId: string | null,
  ) {
    await tx.chummeCategoryAccess.upsert({
      where: {
        chummeCategoryId_userId: { chummeCategoryId: categoryId, userId },
      },
      create: { chummeCategoryId: categoryId, userId, grantedById: ownerId },
      update: {},
    });
    const prior = await tx.roomUserChat.findFirst({
      where: {
        userId,
        chummeSubCategory: { chummeCategoryId: categoryId, deletedAt: null },
      },
      select: { id: true },
    });
    let room = await tx.chummeSubCategory.findFirst({
      where: { chummeCategoryId: categoryId, deletedAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (!room)
      room = await tx.chummeSubCategory.create({
        data: {
          name: "Conversation",
          chummeCategoryId: categoryId,
          ownerId,
          discoveryKeywords: [],
          channelId: [],
        },
        select: { id: true },
      });
    const added = await tx.roomUserChat.createMany({
      data: [
        {
          userId,
          chummeSubCategoryId: room.id,
          userChatRole: userId === ownerId ? "OWNER" : "MEMBER",
        },
      ],
      skipDuplicates: true,
    });
    if (added.count)
      await tx.chummeSubCategory.update({
        where: { id: room.id },
        data: { populationCount: { increment: 1 } },
      });
    if (!prior)
      await tx.chummeCategory.update({
        where: { id: categoryId },
        data: { populationCount: { increment: 1 } },
      });
    return room.id;
  }

  static async join(
    categoryId: string,
    userId: string,
    input: {
      answers: string[];
      acceptRules: boolean;
      inviteToken?: string;
      accessCode?: string;
    },
  ) {
    if (!input.acceptRules)
      throw new BadRequestError("Please accept the community rules");
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ChummeCategory" WHERE "id" = ${categoryId} FOR UPDATE`;
      const category = await tx.chummeCategory.findFirst({
        where: { id: categoryId, deletedAt: null },
      });
      if (!category) throw new NotFoundError("Community not found");
      const existing = await tx.chummeCategoryAccess.findUnique({
        where: {
          chummeCategoryId_userId: { chummeCategoryId: categoryId, userId },
        },
      });
      if (existing || category.ownerId === userId)
        return {
          status: "APPROVED",
          roomId: await this.grantAndJoin(
            tx,
            categoryId,
            userId,
            category.ownerId,
          ),
        };
      let invite = null;
      if (input.inviteToken) {
        const tokenHash = hashInvite(input.inviteToken);
        await tx.$queryRaw`SELECT "id" FROM "CircleInvite" WHERE "tokenHash" = ${tokenHash} FOR UPDATE`;
        invite = await tx.circleInvite.findUnique({ where: { tokenHash } });
        if (
          !invite ||
          invite.categoryId !== categoryId ||
          !inviteIsActive(invite)
        )
          throw new NotFoundError("Invitation not found or expired");
      }
      const validCode =
        category.visibility === "PRIVATE" &&
        category.keyPassword &&
        input.accessCode?.trim().toUpperCase() === category.keyPassword;
      if (category.visibility !== "PUBLIC" && !invite && !validCode)
        throw new ForbiddenError(
          "Use an invitation or the community's join code",
        );
      if (
        input.answers.length !== category.membershipQuestions.length ||
        input.answers.some((answer) => !answer.trim())
      )
        throw new BadRequestError("Answer every membership question");
      const prior = await tx.circleJoinRequest.findUnique({
        where: { categoryId_userId: { categoryId, userId } },
      });
      const answers = category.membershipQuestions.map((question, index) => ({
        question,
        answer: input.answers[index],
      }));
      if (prior?.status === "PENDING") {
        await tx.circleJoinRequest.update({
          where: { id: prior.id },
          data: {
            answers,
            ...(invite ? { inviteId: invite.id } : {}),
            acceptedRulesAt: new Date(),
          },
        });
        return { status: "PENDING" };
      }
      const status = category.membershipApproval ? "PENDING" : "APPROVED";
      await tx.circleJoinRequest.upsert({
        where: { categoryId_userId: { categoryId, userId } },
        create: {
          categoryId,
          userId,
          inviteId: invite?.id,
          answers,
          acceptedRulesAt: new Date(),
          status,
        },
        update: {
          answers,
          inviteId: invite?.id || null,
          status,
          acceptedRulesAt: new Date(),
          reviewedAt: null,
          reviewedById: null,
        },
      });
      if (status === "PENDING") return { status };
      const roomId = await this.grantAndJoin(
        tx,
        categoryId,
        userId,
        category.ownerId,
      );
      if (invite) await this.acceptInvite(tx, invite.id, userId);
      return { status, roomId };
    });
  }

  private static async acceptInvite(tx: Tx, inviteId: string, userId: string) {
    const added = await tx.circleInvite.updateMany({
      where: {
        id: inviteId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        OR: [
          { maxUses: null },
          { maxUses: { gt: tx.circleInvite.fields.uses } },
        ],
      },
      data: { uses: { increment: 1 } },
    });
    if (!added.count)
      throw new BadRequestError(
        "This invitation is full or expired. Ask the owner for another link.",
      );
    await tx.circleInviteVisit.upsert({
      where: { inviteId_userId: { inviteId, userId } },
      create: { inviteId, userId, acceptedAt: new Date() },
      update: { acceptedAt: new Date() },
    });
  }

  static async requests(categoryId: string, userId: string) {
    await this.owner(categoryId, userId);
    return prisma.circleJoinRequest.findMany({
      where: { categoryId, status: "PENDING" },
      orderBy: { createdAt: "asc" },
      take: 100,
      select: {
        id: true,
        answers: true,
        createdAt: true,
        user: { select: { id: true, name: true, username: true } },
      },
    });
  }

  static async review(
    categoryId: string,
    userId: string,
    requestId: string,
    approve: boolean,
  ) {
    const category = await this.owner(categoryId, userId);
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ChummeCategory" WHERE "id" = ${categoryId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "CircleJoinRequest" WHERE "id" = ${requestId} FOR UPDATE`;
      const request = await tx.circleJoinRequest.findFirst({
        where: { id: requestId, categoryId },
      });
      if (!request) throw new NotFoundError("Membership request not found");
      if (request.status !== "PENDING") return { status: request.status };
      if (approve) {
        const grant = await tx.chummeCategoryAccess.findUnique({
          where: {
            chummeCategoryId_userId: {
              chummeCategoryId: categoryId,
              userId: request.userId,
            },
          },
        });
        await this.grantAndJoin(
          tx,
          categoryId,
          request.userId,
          category.ownerId,
        );
        if (request.inviteId && !grant)
          await this.acceptInvite(tx, request.inviteId, request.userId);
      }
      const status = approve ? "APPROVED" : "REJECTED";
      await tx.circleJoinRequest.update({
        where: { id: requestId },
        data: { status, reviewedAt: new Date(), reviewedById: userId },
      });
      return { status };
    });
  }

  static async home(categoryId: string, userId: string, inviteToken?: string) {
    const category = await this.category(categoryId);
    const canEnter = await CircleAccessSvc.hasAccess(category, userId);
    if (category.visibility === "PERSONAL" && !canEnter) {
      const invite = inviteToken ? await this.tokenInvite(inviteToken) : null;
      if (invite?.categoryId !== categoryId)
        throw new NotFoundError("Community not found");
    }
    const request = await prisma.circleJoinRequest.findUnique({
      where: { categoryId_userId: { categoryId, userId } },
      select: { status: true },
    });
    const room = canEnter
      ? await prisma.chummeSubCategory.findFirst({
          where: { chummeCategoryId: categoryId, deletedAt: null },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        })
      : null;
    return {
      category: {
        id: categoryId,
        name: category.name,
        ownerId: category.ownerId,
        visibility: category.visibility,
        rules: category.communityRules,
        questions: category.membershipQuestions,
        requireApproval: category.membershipApproval,
        membershipRequired: category.membershipRequired,
        sourceCommunityUrl:
          category.ownerId === userId ? category.sourceCommunityUrl : null,
      },
      canManage: category.ownerId === userId,
      canEnter,
      roomId: room?.id || null,
      requestStatus: request?.status || null,
      ...(canEnter
        ? {
            discussions: await this.discussions(categoryId, userId),
            events: await this.events(categoryId, userId),
          }
        : { discussions: [], events: [] }),
    };
  }

  static async createDiscussion(
    categoryId: string,
    userId: string,
    input: {
      sourceUrl: string;
      title: string;
      question: string;
      participationGoal: number;
      hostIntroFileId?: string;
      hostIntroDuration?: number;
    },
  ) {
    const category = await this.owner(categoryId, userId);
    const clip = parseConversationClip(input.sourceUrl);
    let room = await prisma.chummeSubCategory.findFirst({
      where: { chummeCategoryId: categoryId, deletedAt: null },
      orderBy: { createdAt: "asc" },
    });
    if (!room)
      room = await prisma.chummeSubCategory.create({
        data: {
          name: "Conversation",
          chummeCategoryId: categoryId,
          ownerId: category.ownerId,
          discoveryKeywords: [],
          channelId: [],
        },
      });
    if (input.hostIntroFileId)
      await this.validateIntro(
        input.hostIntroFileId,
        userId,
        room.id,
        input.hostIntroDuration,
      );
    return prisma.clipDiscussion.create({
      data: {
        categoryId,
        roomId: room.id,
        authorId: userId,
        sourceUrl: clip.url,
        sourcePlatform: clip.platform,
        sourceVideoId: clip.videoId,
        title: input.title,
        question: input.question,
        participationGoal: input.participationGoal,
        hostIntroFileId: input.hostIntroFileId,
      },
    });
  }

  static async validateIntro(
    fileId: string,
    userId: string,
    roomId: string,
    reportedDuration?: number,
  ) {
    const file = await prisma.file.findFirst({
      where: { id: fileId, deletedAt: null },
    });
    if (!file?.fileUrl)
      throw new BadRequestError("Host introduction not found");
    const key = S3Util.getKeyFromUrl(file.fileUrl);
    const meta = file.metaData as any;
    if (
      !key?.startsWith(`recordings/${userId}/`) &&
      meta?.syntheticVoice?.generatedBy !== userId
    )
      throw new ForbiddenError("Choose audio you recorded or generated");
    const allowed = await RoomMediaPolicySvc.assertAllowed({
      fileId,
      roomId,
      userId,
      kind: "voice",
      reportedDuration: meta?.duration || reportedDuration,
    });
    await prisma.file.update({
      where: { id: fileId },
      data: {
        metaData: {
          ...(meta && typeof meta === "object" && !Array.isArray(meta)
            ? meta
            : {}),
          duration: allowed.duration,
        },
      },
    });
  }

  static async updateDiscussion(
    categoryId: string,
    userId: string,
    discussionId: string,
    input: {
      sourceUrl: string;
      title: string;
      question: string;
      participationGoal: number;
      hostIntroFileId?: string;
      hostIntroDuration?: number;
    },
  ) {
    await this.owner(categoryId, userId);
    const draft = await prisma.clipDiscussion.findFirst({
      where: { id: discussionId, categoryId, status: "DRAFT" },
    });
    if (!draft) throw new BadRequestError("Only drafts can be edited");
    const clip = parseConversationClip(input.sourceUrl);
    if (input.hostIntroFileId)
      await this.validateIntro(
        input.hostIntroFileId,
        userId,
        draft.roomId,
        input.hostIntroDuration,
      );
    const updated = await prisma.clipDiscussion.updateMany({
      where: { id: discussionId, categoryId, status: "DRAFT" },
      data: {
        title: input.title,
        question: input.question,
        participationGoal: input.participationGoal,
        sourceUrl: clip.url,
        sourcePlatform: clip.platform,
        sourceVideoId: clip.videoId,
        ...(input.hostIntroFileId
          ? { hostIntroFileId: input.hostIntroFileId }
          : {}),
      },
    });
    if (!updated.count)
      throw new BadRequestError("This discussion was already published");
    return { id: discussionId };
  }

  static async publish(
    categoryId: string,
    userId: string,
    discussionId: string,
  ) {
    await this.owner(categoryId, userId);
    const draft = await prisma.clipDiscussion.findFirst({
      where: { id: discussionId, categoryId },
    });
    if (!draft) throw new NotFoundError("Discussion not found");
    if (!draft.hostIntroFileId)
      throw new BadRequestError(
        "Add a short host voice introduction before publishing",
      );
    await this.validateIntro(draft.hostIntroFileId, userId, draft.roomId);
    const discussion = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "ClipDiscussion" WHERE "id" = ${discussionId} FOR UPDATE`;
      const current = await tx.clipDiscussion.findUniqueOrThrow({
        where: { id: discussionId },
      });
      if (current.status === "PUBLISHED") return current;
      if (current.status !== "DRAFT")
        throw new BadRequestError("This discussion is archived");
      await this.grantAndJoin(tx, categoryId, userId, userId);
      const root = await tx.roomMessage.create({
        data: {
          chummeSubCategoryId: current.roomId,
          authorId: userId,
          content: `${current.title}\n\n${current.question}\n\n${current.sourceUrl}\n\nVoice challenge: ${current.participationGoal} people sharing their own take.`,
        },
      });
      await tx.roomMessage.create({
        data: {
          chummeSubCategoryId: current.roomId,
          authorId: userId,
          parentMessageId: root.id,
          content: "Host introduction",
          voiceMessageId: current.hostIntroFileId,
        },
      });
      return tx.clipDiscussion.update({
        where: { id: current.id },
        data: {
          status: "PUBLISHED",
          publishedAt: new Date(),
          rootMessageId: root.id,
        },
      });
    });
    await CacheUtil.delByPattern(`messages:room:${discussion.roomId}:*`);
    return discussion;
  }

  static async archive(
    categoryId: string,
    userId: string,
    discussionId: string,
  ) {
    await this.owner(categoryId, userId);
    await prisma.clipDiscussion.updateMany({
      where: { id: discussionId, categoryId },
      data: { status: "ARCHIVED" },
    });
  }

  static async discussions(categoryId: string, userId: string) {
    await CircleAccessSvc.assertCategoryAccess(categoryId, userId);
    const category = await this.category(categoryId);
    const rows = await prisma.clipDiscussion.findMany({
      where: {
        categoryId,
        ...(category.ownerId !== userId ? { status: "PUBLISHED" } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    const rootIds = rows.flatMap((row) =>
      row.rootMessageId ? [row.rootMessageId] : [],
    );
    const activity = rootIds.length
      ? await prisma.$queryRaw<
          Array<{ rootId: string; voices: bigint; contributors: bigint }>
        >`
      SELECT m."parentMessageId" AS "rootId", COUNT(*) AS voices, COUNT(DISTINCT m."authorId") AS contributors
      FROM "RoomMessage" m JOIN "File" f ON f."id" = m."voiceMessageId" JOIN "User" u ON u."id" = m."authorId"
      JOIN "ClipDiscussion" d ON d."rootMessageId" = m."parentMessageId"
      WHERE m."parentMessageId" IN (${Prisma.join(rootIds)}) AND m."authorId" <> d."authorId" AND NOT m."isSystem"
        AND NOT u."isDeleted" AND u."email" NOT LIKE '%@chumme.local' AND NOT COALESCE(f."metaData" ? 'syntheticVoice', FALSE)
      GROUP BY m."parentMessageId"
    `
      : [];
    const counts = new Map(
      activity.map((row) => [
        row.rootId,
        {
          voiceReplies: Number(row.voices),
          voiceContributors: Number(row.contributors),
        },
      ]),
    );
    return rows.map((row) => ({
      ...row,
      ...(counts.get(row.rootMessageId || "") || {
        voiceReplies: 0,
        voiceContributors: 0,
      }),
    }));
  }

  static async createEvent(
    categoryId: string,
    userId: string,
    input: {
      title: string;
      agenda: string;
      startsAt: Date;
      durationMinutes: number;
      timeZone: string;
      weekly: boolean;
    },
  ) {
    await this.owner(categoryId, userId);
    nextCommunityOccurrence(input);
    if (input.startsAt <= new Date())
      throw new BadRequestError("Choose a future start time");
    return prisma.circleEvent.create({
      data: { categoryId, createdById: userId, ...input },
    });
  }

  static async events(categoryId: string, userId: string) {
    await CircleAccessSvc.assertCategoryAccess(categoryId, userId);
    const events = await prisma.circleEvent.findMany({
      where: {
        categoryId,
        cancelledAt: null,
        OR: [
          { weekly: true },
          { startsAt: { gte: new Date(Date.now() - 180 * 60_000) } },
        ],
      },
      orderBy: { startsAt: "desc" },
      take: 100,
    });
    const upcoming = events
      .flatMap((event) => {
        const nextStartsAt = nextCommunityOccurrence(event);
        return nextStartsAt ? [{ ...event, nextStartsAt }] : [];
      })
      .sort((a, b) => a.nextStartsAt.getTime() - b.nextStartsAt.getTime());
    const rsvps = upcoming.length
      ? await prisma.circleEventRsvp.findMany({
          where: {
            OR: upcoming.map((event) => ({
              eventId: event.id,
              occurrenceAt: event.nextStartsAt,
            })),
          },
          select: { eventId: true, userId: true },
        })
      : [];
    return upcoming.map((event) => ({
      ...event,
      going: rsvps.filter((rsvp) => rsvp.eventId === event.id).length,
      isGoing: rsvps.some(
        (rsvp) => rsvp.eventId === event.id && rsvp.userId === userId,
      ),
    }));
  }

  static async rsvp(
    categoryId: string,
    userId: string,
    eventId: string,
    going: boolean,
  ) {
    await CircleAccessSvc.assertCategoryAccess(categoryId, userId);
    const event = await prisma.circleEvent.findFirst({
      where: { id: eventId, categoryId, cancelledAt: null },
    });
    const next = event ? nextCommunityOccurrence(event) : null;
    if (!next || !event) throw new NotFoundError("Upcoming event not found");
    const where = {
      eventId_userId_occurrenceAt: { eventId, userId, occurrenceAt: next },
    };
    if (going)
      await prisma.circleEventRsvp.upsert({
        where,
        create: { eventId, userId, occurrenceAt: next },
        update: {},
      });
    else
      await prisma.circleEventRsvp.deleteMany({
        where: { eventId, userId, occurrenceAt: next },
      });
    return { going };
  }

  static async cancelEvent(
    categoryId: string,
    userId: string,
    eventId: string,
  ) {
    await this.owner(categoryId, userId);
    await prisma.circleEvent.updateMany({
      where: { id: eventId, categoryId },
      data: { cancelledAt: new Date() },
    });
  }

  static async discussionThread(
    categoryId: string,
    userId: string,
    discussionId: string,
    before?: string,
  ) {
    await CircleAccessSvc.assertCategoryAccess(categoryId, userId);
    const discussion = await prisma.clipDiscussion.findFirst({
      where: { id: discussionId, categoryId, status: "PUBLISHED" },
    });
    if (!discussion?.rootMessageId)
      throw new NotFoundError("Discussion not found");
    const include = {
      author: {
        select: {
          id: true,
          name: true,
          username: true,
          avatar: { select: { fileUrl: true } },
        },
      },
      voiceMessage: true,
      _count: { select: { replies: true } },
    } as const;
    if (
      before &&
      !(await prisma.roomMessage.findFirst({
        where: { id: before, parentMessageId: discussion.rootMessageId },
        select: { id: true },
      }))
    )
      throw new BadRequestError("Invalid discussion page");
    const [root, replies, intro] = await Promise.all([
      prisma.roomMessage.findUnique({
        where: { id: discussion.rootMessageId },
        include,
      }),
      prisma.roomMessage.findMany({
        where: { parentMessageId: discussion.rootMessageId },
        include,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 101,
        ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      }),
      prisma.roomMessage.findFirst({
        where: {
          parentMessageId: discussion.rootMessageId,
          voiceMessageId: discussion.hostIntroFileId,
          authorId: discussion.authorId,
        },
        include,
        orderBy: { createdAt: "asc" },
      }),
    ]);
    if (!root) throw new NotFoundError("Discussion not found");
    const page = replies.slice(0, 100).reverse();
    const messages = [
      root,
      ...(intro ? [intro] : []),
      ...page.filter((message) => message.id !== intro?.id),
    ];
    return {
      discussion,
      hasMore: replies.length > 100,
      nextCursor: page[0]?.id || null,
      messages: await Promise.all(
        messages.map((message) =>
          ChummeSubCategorySvc.mapMessageWithSignedUrl(message),
        ),
      ),
    };
  }

  static async reply(
    categoryId: string,
    userId: string,
    discussionId: string,
    input: { fileId: string; duration: number; waveform?: number[] },
  ) {
    await CircleAccessSvc.assertCategoryAccess(categoryId, userId);
    const discussion = await prisma.clipDiscussion.findFirst({
      where: { id: discussionId, categoryId, status: "PUBLISHED" },
    });
    if (!discussion?.rootMessageId)
      throw new NotFoundError("Discussion not found");
    await this.validateIntro(
      input.fileId,
      userId,
      discussion.roomId,
      input.duration,
    );
    if (!(await RoomUserChatRepo.isMember(userId, discussion.roomId)))
      await RoomUserChatRepo.joinRoom(userId, discussion.roomId);
    const message = await RoomMessageSvc.createMessage({
      chummeSubCategoryId: discussion.roomId,
      userId,
      content: "Voice message",
      voiceMessageId: input.fileId,
      parentMessageId: discussion.rootMessageId,
      duration: input.duration,
      waveform: input.waveform,
    });
    return ChummeSubCategorySvc.mapMessageWithSignedUrl(message);
  }
}
