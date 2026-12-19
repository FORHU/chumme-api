import { Server } from "socket.io";
import ChummeSubCategorySvc from "../../services/chumme-subcategory.service";
import CircleAccessSvc from "../../services/circle-access.service";
import RoomUserChatSvc from "../../services/room-user-chat.service";
import RoomMessageSvc from "../../services/room-message.service";
import RoomMessageReactionSvc from "../../services/room-message-reaction.service";
import RoomMediaPolicySvc from "../../services/room-media-policy.service";
import RoomMessagePinSvc from "../../services/room-message-pin.service";
import CircleCacheSvc from "../../services/circle-cache.service";
import { PresenceBatcher } from "../../utils/presence-batcher";
import ChatWonderSvc from "../../services/chat-wonder.service";
import { sendChat } from "../../utils/chat-wonder-api";
import { parseChatWonderResponse } from "../../utils/chat-wonder";
import RoomMessageRepo from "../../repositories/room-message.repository";
import CacheUtil from "../../utils/cache.util";
import logger from "../../utils/logger";

export const registerRoomHandlers = (
  io: Server,
  socket: any,
  presenceBatcher: PresenceBatcher,
) => {
  /**
   * JOIN ROOM
   */
  socket.on("join_room", async (data: any) => {
    try {
      const room_id = typeof data === "string" ? data : data.room_id;
      const roomName =
        typeof data === "object" ? data.roomName : "Unknown Room";

      if (!room_id) {
        return socket.emit("join_room_failed", { message: "room_id missing" });
      }

      const room = await ChummeSubCategorySvc.findById(room_id);
      if (!room) {
        return socket.emit("join_room_failed", {
          room_id,
          message: "Room does not exist",
        });
      }

      // PRIVATE / PERSONAL Circles: owner and granted users only
      try {
        await CircleAccessSvc.assertRoomAccess(room_id, socket.user.id);
      } catch (err: any) {
        return socket.emit("join_room_failed", {
          room_id,
          message: err.message,
        });
      }

      // Persistent Membership (RoomUserChat)
      const isMember = await RoomUserChatSvc.checkMembership(
        socket.user.id,
        room_id,
      );
      if (!isMember) {
        await RoomUserChatSvc.joinRoom(
          socket.user.id,
          room_id,
          data.keyPassword,
          "MEMBER",
        );
        logger.debug(
          `[Circles] Persistent membership created for ${socket.user.id} in ${room_id}`,
        );
      }

      // Ephemeral Presence (Redis)
      await CircleCacheSvc.addRoomPresence(room_id, socket.user.id, {
        userId: socket.user.id,
        name: socket.user.name,
        avatar: socket.user.avatar,
      });

      socket.join(room_id);

      // Lets the client cap the recorder and hide video upload for members
      const mediaLimits = await RoomMediaPolicySvc.getLimits(
        room_id,
        socket.user.id,
      );

      socket.emit("join_room_success", {
        room_id,
        message: "Successfully joined room",
        mediaLimits,
      });

      presenceBatcher.addJoin(room_id, socket.user.id);

      logger.debug(
        `[Circles] ✔ ${socket.user.name} joined room: ${roomName} (${room_id})`,
      );
    } catch (err) {
      logger.error("[Circles] Join room error:", err);
      socket.emit("join_room_failed", { message: "Internal server error" });
    }
  });

  /**
   * SEND MESSAGE
   */
  socket.on("send_message_to_room", async (data: any) => {
    try {
      const {
        room_id,
        message,
        roomName,
        voiceMessageId,
        videoMessageId,
        parentMessageId,
        duration,
        waveform,
        attachment,
        imageMessageId,
        imageWidth,
        imageHeight,
      } = data;
      const text = typeof message === "string" ? message : "";
      // A photo post may go without a caption.
      if (!room_id || (text.trim() === "" && !imageMessageId)) {
        return socket.emit("not_allowed", {
          message: "Missing required fields",
        });
      }

      // 1. Send message via service (it will check membership)
      const newMessage = await RoomMessageSvc.createMessage({
        chummeSubCategoryId: room_id,
        userId: socket.user.id,
        content: text,
        voiceMessageId,
        videoMessageId,
        parentMessageId,
        duration,
        waveform,
        attachment,
        imageMessageId,
        imageWidth,
        imageHeight,
      });

      // 2. Map message for frontend
      const mappedMessage =
        await ChummeSubCategorySvc.mapMessageWithSignedUrl(newMessage);

      // 3. If client sent a waveform, enrich the voiceNote. Duration stays the
      // server-measured one.
      if (mappedMessage.voiceNote && waveform) {
        mappedMessage.voiceNote.waveform =
          waveform || mappedMessage.voiceNote.waveform;
      }

      // 4. Broadcast
      io.to(room_id).emit("send_message_to_room", {
        ...mappedMessage,
        room_id,
      });

      logger.debug(
        `[Circles] Message from ${socket.user.id} in ${roomName} (${text.length} chars)`,
      );

      // 5. If message mentions @chumme, invoke AI and broadcast its reply,
      // as a comment under the post that asked (or under that post's post).
      if (text.toLowerCase().includes("@chumme")) {
        (async () => {
          try {
            const strippedInput = text.replace(/@chumme/gi, "").trim();
            if (!strippedInput) return;

            const sessionId =
              (await ChatWonderSvc.generateChatSessionId(socket.user.id)) ?? "";
            const prompt = await ChatWonderSvc.additionalPrompt(strippedInput);

            const result = await sendChat({
              user_input: prompt,
              user_history_select: "",
              session_id: sessionId,
            });

            const parsed = parseChatWonderResponse(result?.response || "");

            // Save AI reply directly (bypass membership check — isSystem message)
            await CacheUtil.delByPattern(`messages:room:${room_id}:*`);
            const aiRoomMessage = await RoomMessageRepo.createMessage({
              chummeSubCategoryId: room_id,
              authorId: socket.user.id,
              content: parsed.message,
              isSystem: true,
              // Every top-level message is a post in the room's feed; the
              // answer belongs in its comments, not as a post of its own.
              parentMessageId: newMessage.parentMessageId ?? newMessage.id,
            });

            const mappedAiMessage =
              await ChummeSubCategorySvc.mapMessageWithSignedUrl(aiRoomMessage);

            io.to(room_id).emit("send_message_to_room", {
              ...mappedAiMessage,
              room_id,
              isChumme: true,
              videos: parsed.videos,
            });

            logger.debug(`[Circles] @chumme replied in ${roomName}`);
          } catch (err: any) {
            logger.error("[Circles] @chumme error:", err);
            socket.emit("error", { message: "Chumme failed to respond" });
          }
        })();
      }
    } catch (err: any) {
      logger.error("[Circles] Send message error:", err);
      socket.emit("error", {
        message: err.message || "Failed to send message",
      });
    }
  });

  /**
   * TOGGLE REACTION
   *
   * `{ room_id, messageId, emoji }`. Adds the caller's emoji to the message,
   * or removes it if it's already there, then broadcasts the message's full
   * reaction list to the room as `message_reaction_updated`. The sender gets
   * the same broadcast and, if they asked for one, an ack.
   */
  socket.on(
    "toggle_message_reaction",
    async (data: any, ack?: (response: unknown) => void) => {
      const reply = typeof ack === "function" ? ack : () => {};
      const room_id = data?.room_id;
      const messageId = data?.messageId;
      try {
        if (typeof room_id !== "string" || typeof messageId !== "string") {
          return reply({ ok: false, message: "Missing required fields" });
        }

        const { added, reactions } = await RoomMessageReactionSvc.toggle({
          roomId: room_id,
          messageId,
          userId: socket.user.id,
          emoji: data?.emoji,
        });

        io.to(room_id).emit("message_reaction_updated", {
          room_id,
          messageId,
          reactions,
        });
        reply({ ok: true, added, messageId, reactions });
      } catch (err: any) {
        if (!err?.statusCode || err.statusCode >= 500) {
          logger.error("[Circles] Toggle reaction error:", err);
        }
        reply({
          ok: false,
          messageId,
          message: err?.statusCode ? err.message : "Failed to react",
        });
      }
    },
  );

  /**
   * PIN / UNPIN A MESSAGE
   *
   * `{ room_id, messageId, pinned }`. Community Admins only. Broadcasts the
   * room's full pin list, newest first, as `room_pins_updated`; the sender
   * gets it too, plus an ack if they asked for one.
   */
  socket.on(
    "set_message_pinned",
    async (data: any, ack?: (response: unknown) => void) => {
      const reply = typeof ack === "function" ? ack : () => {};
      const room_id = data?.room_id;
      const messageId = data?.messageId;
      try {
        if (
          typeof room_id !== "string" ||
          typeof messageId !== "string" ||
          typeof data?.pinned !== "boolean"
        ) {
          return reply({ ok: false, message: "Missing required fields" });
        }

        const pins = await RoomMessagePinSvc.setPinned({
          roomId: room_id,
          messageId,
          userId: socket.user.id,
          pinned: data.pinned,
        });

        io.to(room_id).emit("room_pins_updated", { room_id, pins });
        reply({ ok: true, messageId, pins });
      } catch (err: any) {
        if (!err?.statusCode || err.statusCode >= 500) {
          logger.error("[Circles] Set pinned error:", err);
        }
        reply({
          ok: false,
          messageId,
          message: err?.statusCode ? err.message : "Failed to update the pin",
        });
      }
    },
  );

  /**
   * LEAVE ROOM (Presence only, keeps persistent membership)
   */
  socket.on("leave_room", async (data: any) => {
    try {
      const room_id = typeof data === "string" ? data : data.room_id;
      if (!room_id) return;

      await CircleCacheSvc.removeRoomPresence(room_id, socket.user.id);
      socket.leave(room_id);

      presenceBatcher.addLeave(room_id, socket.user.id);

      socket.emit("leave_room_success", { room_id });
      logger.debug(
        `[Circles] 🚪 ${socket.user.name} left room presence: ${room_id}`,
      );
    } catch (err) {
      logger.error("[Circles] Leave room error:", err);
    }
  });
};
