import RoomMessageRepo from "../repositories/room-message.repository";
import RoomMediaPolicySvc from "./room-media-policy.service";
import ChummeSubCategorySvc from "./chumme-subcategory.service";
import CacheUtil from "../utils/cache.util";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from "../utils/error.util";

/**
 * Messages pinned to the top of a Circle room.
 *
 * Only a Community Admin (the room's or its Circle's owner) pins or unpins,
 * and every member sees the same pins. A pin is a timestamp on the message,
 * so deleting the message takes its pin with it.
 */
export default class RoomMessagePinSvc {
  /** Past this the banner stops being a short list of announcements. */
  static readonly MAX_PINS = 5;

  /** The room's pins, newest first, mapped like a live message. */
  static async list(roomId: string) {
    const pinned = await RoomMessageRepo.getPinnedMessages(roomId);
    return Promise.all(
      pinned.map((m) => ChummeSubCategorySvc.mapMessageWithSignedUrl(m)),
    );
  }

  /**
   * Pins or unpins [messageId] and returns the room's pins afterwards.
   * Pinning one that's already pinned, or unpinning one that isn't, changes
   * nothing and isn't an error: two admins can tap at once.
   */
  static async setPinned(params: {
    roomId: string;
    messageId: string;
    userId: string;
    pinned: boolean;
  }) {
    const isAdmin = await RoomMediaPolicySvc.isCommunityAdmin(
      params.roomId,
      params.userId,
    );
    if (!isAdmin) {
      throw new ForbiddenError(
        "Only the community admin can pin messages in this room",
      );
    }

    const message = await RoomMessageRepo.findMessageById(params.messageId);
    if (!message || message.chummeSubCategoryId !== params.roomId) {
      throw new NotFoundError("Message not found");
    }

    const isPinned = message.pinnedAt != null;
    if (params.pinned && !isPinned) {
      const count = await RoomMessageRepo.countPinned(params.roomId);
      if (count >= this.MAX_PINS) {
        throw new BadRequestError(
          `A room can have at most ${this.MAX_PINS} pinned messages. Unpin one first.`,
        );
      }
      await RoomMessageRepo.setPinned(params.messageId, params.userId);
    } else if (!params.pinned && isPinned) {
      await RoomMessageRepo.setPinned(params.messageId, null);
    }

    // Room history is cached; a stale page would show the old pin state.
    await CacheUtil.delByPattern(`messages:room:${params.roomId}:*`);
    return this.list(params.roomId);
  }
}
