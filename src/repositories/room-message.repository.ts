import { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import type { MessageAttachment } from "../utils/room-message-attachment.util";

const mediaFile = {
  select: {
    id: true,
    fileUrl: true,
    metaData: true,
  },
} as const;

/** What every message read returns: author, media, reactions, reply count. */
const messageInclude = {
  author: {
    select: {
      id: true,
      username: true,
      name: true,
      avatarId: true,
      avatar: {
        select: {
          fileUrl: true,
        },
      },
    },
  },
  voiceMessage: mediaFile,
  videoMessage: mediaFile,
  imageMessage: mediaFile,
  reactions: {
    include: {
      user: {
        select: {
          id: true,
          username: true,
        },
      },
    },
  },
  _count: {
    select: {
      replies: true,
    },
  },
} satisfies Prisma.RoomMessageInclude;

/**
 * Which top-level messages a room read returns. `chat`: the conversation, no
 * posts. `posts`: the Posts feed only. `all`: both, as before posts existed,
 * for builds that don't ask.
 */
export type RoomMessageKind = "all" | "chat" | "posts";

export default class RoomMessageRepo {
  /**
   * Create a new message in a room
   */
  static async createMessage(data: {
    chummeSubCategoryId: string;
    authorId: string;
    content?: any;
    voiceMessageId?: string;
    videoMessageId?: string;
    imageMessageId?: string;
    parentMessageId?: string;
    isSystem?: boolean;
    isPost?: boolean;
    attachment?: MessageAttachment;
  }) {
    return prisma.roomMessage.create({
      data: {
        chummeSubCategoryId: data.chummeSubCategoryId,
        authorId: data.authorId,
        // `??`, not `||`: a post may have no caption.
        content: data.content ?? null,
        voiceMessageId: data.voiceMessageId || null,
        videoMessageId: data.videoMessageId || null,
        imageMessageId: data.imageMessageId || null,
        ...(data.attachment ? { attachment: data.attachment } : {}),
        parentMessageId: data.parentMessageId || null,
        isSystem: data.isSystem ?? false,
        isPost: data.isPost ?? false,
      },
      include: messageInclude,
    });
  }

  /**
   * Get messages for a room with pagination and threading support
   */
  static async getRoomMessages(
    chummeSubCategoryId: string,
    page: number = 1,
    limit: number = 20,
    parentMessageId?: string,
    kind: RoomMessageKind = "all",
  ) {
    const skip = (page - 1) * limit;

    return prisma.roomMessage.findMany({
      where: {
        chummeSubCategoryId,
        parentMessageId: parentMessageId || null, // Top level messages if no parentId
        // A thread is a thread whatever its parent is, so `kind` only narrows
        // the top level.
        ...(!parentMessageId && kind === "chat" ? { isPost: false } : {}),
        ...(!parentMessageId && kind === "posts" ? { isPost: true } : {}),
      },
      skip,
      take: limit,
      include: messageInclude,
      orderBy: {
        createdAt: "desc",
      },
    });
  }

  /** A room's pinned messages, newest pin first. */
  static async getPinnedMessages(chummeSubCategoryId: string) {
    return prisma.roomMessage.findMany({
      where: { chummeSubCategoryId, pinnedAt: { not: null } },
      include: messageInclude,
      orderBy: { pinnedAt: "desc" },
    });
  }

  static async countPinned(chummeSubCategoryId: string) {
    return prisma.roomMessage.count({
      where: { chummeSubCategoryId, pinnedAt: { not: null } },
    });
  }

  /** Pins the message, or with `pinnedById` null, unpins it. */
  static async setPinned(id: string, pinnedById: string | null) {
    return prisma.roomMessage.update({
      where: { id },
      data: {
        pinnedAt: pinnedById ? new Date() : null,
        pinnedById,
      },
    });
  }

  /**
   * Find message by ID
   */
  static async findMessageById(id: string) {
    return prisma.roomMessage.findUnique({
      where: { id },
      include: {
        author: true,
        reactions: true,
      },
    });
  }

  /**
   * Remove message
   */
  static async removeMessage(id: string) {
    // The reaction FK is ON DELETE RESTRICT, so a reacted-to message can only
    // go once its reactions have.
    const [, deleted] = await prisma.$transaction([
      prisma.roomMessageReaction.deleteMany({ where: { messageId: id } }),
      prisma.roomMessage.delete({ where: { id } }),
    ]);
    return deleted;
  }
}
