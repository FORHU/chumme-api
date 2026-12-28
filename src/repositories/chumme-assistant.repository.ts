import { AssistantInputKind, AssistantReplyStatus } from "@prisma/client";
import { prisma } from "../utils/prisma";

/** How many of a post's latest comments Chumme reads before answering. */
const CONTEXT_COMMENTS = 10;

const authorName = { select: { username: true } } as const;

export default class ChummeAssistantRepo {
  /** What Chumme knows about the room it's answering in. */
  static async findRoom(roomId: string) {
    return prisma.chummeSubCategory.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        name: true,
        note: true,
        assistantEnabled: true,
        assistantNote: true,
        chummeCategory: { select: { name: true } },
      },
    });
  }

  static async updateSettings(
    roomId: string,
    data: { assistantEnabled?: boolean; assistantNote?: string | null },
  ) {
    return prisma.chummeSubCategory.update({
      where: { id: roomId },
      data,
      select: { assistantEnabled: true, assistantNote: true },
    });
  }

  /** The post, and its latest comments oldest first. */
  static async findThread(postId: string) {
    const [post, latest] = await Promise.all([
      prisma.roomMessage.findUnique({
        where: { id: postId },
        select: { content: true, isSystem: true, author: authorName },
      }),
      prisma.roomMessage.findMany({
        where: { parentMessageId: postId },
        orderBy: { createdAt: "desc" },
        take: CONTEXT_COMMENTS,
        select: {
          id: true,
          content: true,
          isSystem: true,
          author: authorName,
        },
      }),
    ]);
    return { post, comments: latest.reverse() };
  }

  static async createReply(data: {
    roomId: string;
    questionMessageId: string;
    askedById: string;
    inputKind: AssistantInputKind;
    question: string;
  }) {
    return prisma.assistantReply.create({
      data: { ...data, status: AssistantReplyStatus.THINKING },
      select: { id: true },
    });
  }

  static async finishReply(
    id: string,
    data: {
      status: AssistantReplyStatus;
      replyMessageId?: string;
      error?: string;
      llmMs?: number;
    },
  ) {
    return prisma.assistantReply.update({ where: { id }, data });
  }
}
