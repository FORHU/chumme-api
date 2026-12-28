import RoomMessageRepo from "../repositories/room-message.repository";
import RoomUserChatRepo from "../repositories/room-user-chat.repository";
import RoomMediaPolicySvc from "./room-media-policy.service";
import ReplyPushSvc from "./reply-push.service";
import ChummeSubCategorySvc from "./chumme-subcategory.service";
import { assistantAuthor } from "./chumme-assistant-user";
import CacheUtil from "../utils/cache.util";
import S3Util from "../utils/s3.util";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from "../utils/error.util";
import { prisma } from "../utils/prisma";
import logger from "../utils/logger";
import { parseMessageAttachment } from "../utils/room-message-attachment.util";

export default class RoomMessageSvc {
  /**
   * Create a new message or reply
   */
  static async createMessage(data: {
    chummeSubCategoryId: string;
    userId: string;
    content: any;
    voiceMessageId?: string;
    videoMessageId?: string;
    parentMessageId?: string;
    /** Client-reported; only used when the file can't be probed */
    duration?: number;
    waveform?: number[];
    /** A KLIPY GIF or sticker; checked by parseMessageAttachment. */
    attachment?: unknown;
    /**
     * A photo: a File uploaded under the `images` category. Community
     * Admins only, like video, and only on a top-level message (a post).
     */
    imageMessageId?: string;
    /** The photo's pixel size, client-reported, for laying the card out. */
    imageWidth?: number;
    imageHeight?: number;
  }) {
    // 0. Shape checks first: they need no database.
    const attachment = parseMessageAttachment(data.attachment);
    if (attachment && (data.voiceMessageId || data.videoMessageId)) {
      throw new BadRequestError(
        "A message can carry a GIF or sticker, or a voice note or video — not both",
      );
    }
    this.assertImageShape(data, attachment != null);

    // 1. Verify user is a member of the room
    const isMember = await RoomUserChatRepo.isMember(
      data.userId,
      data.chummeSubCategoryId,
    );
    if (!isMember) {
      throw new Error(
        "Access denied: You must be a member of this room to send messages",
      );
    }

    // 2. If it's a reply, verify parent message exists and belongs to the same room
    if (data.parentMessageId) {
      const parent = await RoomMessageRepo.findMessageById(
        data.parentMessageId,
      );
      if (!parent) throw new Error("Parent message not found");
      if (parent.chummeSubCategoryId !== data.chummeSubCategoryId) {
        throw new Error("Parent message does not belong to this room");
      }
    }

    // 2b. Photos are the Community Admin's, like video.
    if (data.imageMessageId) {
      const isAdmin = await RoomMediaPolicySvc.isCommunityAdmin(
        data.chummeSubCategoryId,
        data.userId,
      );
      if (!isAdmin) {
        throw new ForbiddenError(
          "Only the community admin can share photos in this room",
        );
      }
      await this.assertOwnImage(data.imageMessageId, data.userId);
      const width = Number(data.imageWidth);
      const height = Number(data.imageHeight);
      if (width > 0 && height > 0) {
        await this.persistMediaMeta(data.imageMessageId, { width, height });
      }
    }

    // 3. Enforce the room's media limits (admin: 30s voice + 30s video,
    // members: 7s voice, no video). Durations are measured server-side.
    if (data.voiceMessageId && data.videoMessageId) {
      throw new BadRequestError(
        "A message can carry a voice note or a video, not both",
      );
    }
    if (data.voiceMessageId) {
      const { duration } = await RoomMediaPolicySvc.assertAllowed({
        roomId: data.chummeSubCategoryId,
        userId: data.userId,
        kind: "voice",
        fileId: data.voiceMessageId,
        reportedDuration: data.duration,
      });
      await this.persistMediaMeta(data.voiceMessageId, {
        duration,
        ...(data.waveform?.length ? { waveform: data.waveform } : {}),
      });
    }
    if (data.videoMessageId) {
      const allowed = await RoomMediaPolicySvc.assertAllowed({
        roomId: data.chummeSubCategoryId,
        userId: data.userId,
        kind: "video",
        fileId: data.videoMessageId,
        reportedDuration: data.duration,
      });
      // Over the limit: keep the first 30s rather than refuse it. Before the
      // poster, which is taken from the trimmed file.
      const duration = allowed.trimTo
        ? await RoomMediaPolicySvc.trimVideo({
            fileId: data.videoMessageId,
            userId: data.userId,
            seconds: allowed.trimTo,
          })
        : allowed.duration;
      const poster = await RoomMediaPolicySvc.makePoster({
        fileId: data.videoMessageId,
        userId: data.userId,
        duration,
      });
      await this.persistMediaMeta(data.videoMessageId, {
        duration,
        // How long the upload was before it was trimmed.
        ...(allowed.trimTo ? { trimmedFrom: allowed.duration } : {}),
        ...(poster ?? {}),
      });
    }

    // 4. Clear cache
    await CacheUtil.delByPattern(`messages:room:${data.chummeSubCategoryId}:*`);

    // 5. Create message
    const message = await RoomMessageRepo.createMessage({
      chummeSubCategoryId: data.chummeSubCategoryId,
      authorId: data.userId,
      content: data.content,
      voiceMessageId: data.voiceMessageId,
      videoMessageId: data.videoMessageId,
      imageMessageId: data.imageMessageId,
      parentMessageId: data.parentMessageId,
      attachment,
    });

    // 6. Push the replied-to author. Not awaited: the reply is already saved,
    // and the sender shouldn't wait on FCM.
    if (message.parentMessageId) void ReplyPushSvc.notify(message);

    return message;
  }

  /**
   * Every top-level message is a post in the room's feed; its replies are its
   * comments. A photo goes on a post only (not a comment), alone: no voice
   * note, video or GIF beside it. Its caption may be empty.
   */
  static assertImageShape(
    data: {
      imageMessageId?: string;
      voiceMessageId?: string;
      videoMessageId?: string;
      parentMessageId?: string;
    },
    hasAttachment: boolean,
  ) {
    if (!data.imageMessageId) return;
    if (data.parentMessageId) {
      throw new BadRequestError("Photos can be posted, not commented");
    }
    if (data.voiceMessageId || data.videoMessageId || hasAttachment) {
      throw new BadRequestError(
        "A post can carry one photo, video, voice note or GIF",
      );
    }
  }

  /**
   * The photo must be an image this user uploaded: upload-policy.ts files
   * every image under `images/<userId>/`, with its type checked at signing.
   */
  static async assertOwnImage(fileId: string, userId: string) {
    const file = await prisma.file.findUnique({
      where: { id: fileId },
      select: { fileUrl: true, deletedAt: true },
    });
    if (!file || file.deletedAt || !file.fileUrl) {
      throw new NotFoundError("Photo not found");
    }
    const key: string | undefined = (S3Util as any).getKeyFromUrl(file.fileUrl);
    if (!key?.startsWith(`images/${userId}/`)) {
      throw new BadRequestError("That file isn't a photo you uploaded");
    }
  }

  /**
   * Persist duration/waveform on the file record so messages loaded from
   * history show the real duration instead of 0:00
   */
  static async persistMediaMeta(
    fileId: string,
    patch: Record<string, unknown>,
  ) {
    try {
      const file = await prisma.file.findUnique({
        where: { id: fileId },
        select: { metaData: true },
      });
      if (!file) return;
      const existing =
        file.metaData && typeof file.metaData === "object"
          ? (file.metaData as Record<string, unknown>)
          : {};
      await prisma.file.update({
        where: { id: fileId },
        data: { metaData: { ...existing, ...patch } as any },
      });
    } catch (err) {
      // Metadata enrichment is best-effort — never block the message itself
      logger.error("[RoomMessageSvc] Failed to persist media metadata:", err);
    }
  }

  /**
   * Get messages for a room (top-level or threaded)
   */
  static async getRoomMessages(
    chummeSubCategoryId: string,
    userId: string,
    page: number = 1,
    limit: number = 20,
    parentMessageId?: string,
  ) {
    // 1. Verify membership
    const isMember = await RoomUserChatRepo.isMember(
      userId,
      chummeSubCategoryId,
    );
    if (!isMember) {
      throw new Error(
        "Access denied: You must be a member of this room to view messages",
      );
    }

    // 2. Fetch messages
    const messages = await RoomMessageRepo.getRoomMessages(
      chummeSubCategoryId,
      page,
      limit,
      parentMessageId,
    );
    return this.withAssistantAuthor(await this.withImageNotes(messages));
  }

  /**
   * Marks Chumme's answers (`isSystem`, the only system messages in a Circle
   * room) with `isAssistant` and shows them as written by the Chumme user. Its
   * early answers were saved under the asker's account.
   */
  static async withAssistantAuthor<T extends { isSystem?: boolean }>(
    messages: T[],
  ) {
    if (!messages.some((m) => m.isSystem)) {
      return messages.map((m) => ({ ...m, isAssistant: false }));
    }
    const author = await assistantAuthor();
    return messages.map((m) =>
      m.isSystem
        ? { ...m, author, isAssistant: true }
        : { ...m, isAssistant: false },
    );
  }

  /**
   * Adds `imageNote` (a signed URL and the photo's size) to each post with a
   * photo. History rows are otherwise returned as stored, as before.
   */
  static async withImageNotes<T extends { imageMessage?: unknown }>(
    messages: T[],
  ) {
    return Promise.all(
      messages.map(async (m) =>
        m.imageMessage
          ? { ...m, imageNote: await ChummeSubCategorySvc.imageNoteFor(m) }
          : m,
      ),
    );
  }

  /**
   * Remove a message
   */
  static async removeMessage(messageId: string, userId: string) {
    const message = await RoomMessageRepo.findMessageById(messageId);
    if (!message) throw new Error("Message not found");

    // Only author or admins (implement admin check if needed) can delete
    if (message.authorId !== userId) {
      throw new Error(
        "Permission denied: You can only delete your own messages",
      );
    }

    return RoomMessageRepo.removeMessage(messageId);
  }
}
