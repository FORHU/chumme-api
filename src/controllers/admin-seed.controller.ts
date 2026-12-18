import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { seedRoomChats } from "../../prisma/seeders/roomChat.seeder";
import { seedRoomLinks } from "../../prisma/seeders/roomLinks.seeder";
import { prepareVoiceClipsFromBuffers } from "../../prisma/seeders/voiceNotes";

/**
 * Runs the chat/voice/link seeders against a single community room from inside
 * the deployed API, so seeding a room doesn't need direct database access.
 *
 * Everything the seeders write is keyed on UUIDv5 ids derived from the room id,
 * so calling this twice for the same room adds nothing new the second time —
 * apart from attaching any newly uploaded voice clips to the existing backlog.
 */
export default class AdminSeedCtrl {
  /**
   * GET /v1/admin/seed/rooms?search=blackpink
   * Find a room's id by name, with how much it already holds.
   */
  static async findRooms(req: Request, res: Response) {
    try {
      const search = String(req.query.search ?? "").trim();
      if (!search) {
        return res
          .status(400)
          .json({ message: "Query parameter 'search' is required" });
      }

      const rooms = await prisma.chummeSubCategory.findMany({
        where: {
          deletedAt: null,
          name: { contains: search, mode: "insensitive" },
        },
        select: {
          id: true,
          name: true,
          populationCount: true,
          chummeCategory: { select: { id: true, name: true } },
          _count: { select: { roomMessages: true } },
        },
        orderBy: { name: "asc" },
        take: 50,
      });

      return res.json({
        message: `${rooms.length} room(s) found`,
        data: rooms.map((r) => ({
          id: r.id,
          name: r.name,
          category: r.chummeCategory,
          members: r.populationCount,
          messages: r._count.roomMessages,
        })),
      });
    } catch (error: any) {
      return res
        .status(500)
        .json({ message: error.message || "Internal server error" });
    }
  }

  /**
   * POST /v1/admin/seed/room-chat   (multipart/form-data)
   *
   *   roomId      the room's id                       ┐ one of
   *   roomName    exact name, e.g. "Blackpink Broome" ┘
   *   voices      audio files (mp3/m4a/aac/wav/ogg), repeat the field per file
   *   messages    messages to generate (default 24, max 200)
   *   voiceRatio  share of messages that are voice notes, 0–0.9 (default 0.12)
   *   links       "true" to also post TikTok/Instagram/Facebook links
   */
  static async seedRoomChat(req: Request, res: Response) {
    try {
      const roomId = String(req.body.roomId ?? "").trim();
      const roomName = String(req.body.roomName ?? "").trim();

      if (!roomId && !roomName) {
        return res
          .status(400)
          .json({ message: "Provide 'roomId' or 'roomName'" });
      }

      const room = roomId
        ? await prisma.chummeSubCategory.findFirst({
            where: { id: roomId, deletedAt: null },
            select: { id: true, name: true },
          })
        : await resolveRoomByName(roomName);

      if (room && "ambiguous" in room) {
        return res.status(409).json({
          message: `More than one room is named "${roomName}". Pass 'roomId' instead.`,
          data: room.ambiguous,
        });
      }
      if (!room) {
        return res.status(404).json({
          message: `Room not found: ${roomId || roomName}. Use GET /v1/admin/seed/rooms?search=… to look it up.`,
        });
      }

      const messages = parseNumber(req.body.messages);
      if (
        messages !== undefined &&
        (!Number.isInteger(messages) || messages < 1 || messages > 200)
      ) {
        return res
          .status(400)
          .json({ message: "'messages' must be a whole number from 1 to 200" });
      }

      const voiceRatio = parseNumber(req.body.voiceRatio);
      if (voiceRatio !== undefined && !(voiceRatio >= 0 && voiceRatio <= 0.9)) {
        return res
          .status(400)
          .json({ message: "'voiceRatio' must be between 0 and 0.9" });
      }

      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      const voiceClips = files.length
        ? await prepareVoiceClipsFromBuffers(
            prisma,
            files.map((f) => ({
              name: f.originalname,
              buffer: f.buffer,
              mimetype: f.mimetype,
            })),
          )
        : undefined;

      if (files.length && !voiceClips?.length) {
        return res.status(422).json({
          message:
            "None of the uploaded voice files could be processed (check the type and S3 config).",
        });
      }

      const chat = await seedRoomChats(prisma, {
        roomIds: [room.id],
        // Undefined → the seeder falls back to prisma/seed-assets/voice/ on disk.
        voiceClips,
        messagesPerRoom: messages,
        voiceRatio,
      });

      const links =
        String(req.body.links) === "true"
          ? await seedRoomLinks(prisma, { roomIds: [room.id] })
          : null;

      return res.json({
        message: `Seeded "${room.name}"`,
        data: {
          room,
          added: {
            members: chat.members,
            messages: chat.messages,
            replies: chat.replies,
            reactions: chat.reactions,
            links: links?.links ?? 0,
          },
          voiceClipsUsed: chat.voiceClips,
          voiceNotesInRoom: chat.voiceNotes,
        },
      });
    } catch (error: any) {
      return res
        .status(500)
        .json({ message: error.message || "Internal server error" });
    }
  }
}

function parseNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

/** Exact (case-insensitive) name match; reports ambiguity rather than guessing. */
async function resolveRoomByName(
  name: string,
): Promise<
  | { id: string; name: string }
  | { ambiguous: { id: string; name: string }[] }
  | null
> {
  const matches = await prisma.chummeSubCategory.findMany({
    where: { deletedAt: null, name: { equals: name, mode: "insensitive" } },
    select: { id: true, name: true },
    take: 10,
  });
  if (matches.length === 0) return null;
  if (matches.length > 1) return { ambiguous: matches };
  return matches[0];
}
