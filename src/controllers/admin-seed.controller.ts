import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { seedRoomChats } from "../../prisma/seeders/roomChat.seeder";
import { seedRoomLinks } from "../../prisma/seeders/roomLinks.seeder";
import {
  findSeededVoiceClips,
  prepareVoiceClips,
  prepareVoiceClipsFromBuffers,
  type VoiceClip,
} from "../../prisma/seeders/voiceNotes";
import {
  BLACKPINK_VOICE_DIR,
  seedBlackpinkBroome,
} from "../../prisma/seeders/blackpinkBroome.seeder";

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

  /**
   * GET /v1/admin/seed/voices
   * Voice clips earlier seed runs already uploaded — reusable via
   * `voiceSource=existing`. Real users' voice messages are never listed.
   */
  static async listSeededVoices(_req: Request, res: Response) {
    try {
      const clips = await findSeededVoiceClips(prisma);
      return res.json({
        message: `${clips.length} seeded voice clip(s)`,
        data: clips.map((c) => ({
          fileId: c.fileId,
          filename: c.label,
          duration: c.duration,
          aiGenerated: c.synthetic,
          transcript: c.transcript ?? null,
          fileUrl: c.fileUrl,
        })),
      });
    } catch (error: any) {
      return res
        .status(500)
        .json({ message: error.message || "Internal server error" });
    }
  }

  /**
   * POST /v1/admin/seed/blackpink-broome   (multipart/form-data or JSON)
   *
   *   withChat      "true" → the scripted fan chat (blackpinkChat.data.ts)
   *   withLinks     "true" → curated BLACKPINK clips in the lounge
   *   adopt         "true" → take over an existing "BLACKPINK Broome" not made by the seeder
   *   voiceSource   bundled  (default) clips shipped in prisma/seed-assets/voice/blackpink/
   *                 upload   the files sent in `voices` (+ their `.json` AI sidecars)
   *                 existing clips earlier seed runs uploaded; narrow with `voiceFileIds`
   *                 none     no voice notes
   *   voiceFileIds  comma-separated File ids, for voiceSource=existing
   *   humanRecorded "true" → allow uploaded audio without an AI sidecar (real recordings)
   *
   * Idempotent: every row has a derived id, so repeating the call adds only
   * what is new (e.g. clips not posted before).
   */
  static async seedBlackpinkBroome(req: Request, res: Response) {
    try {
      const flag = (name: string) => String(req.body?.[name]) === "true";
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      const voiceSource = String(
        req.body?.voiceSource || (files.length ? "upload" : "bundled"),
      );

      let voiceClips: VoiceClip[] = [];
      if (voiceSource === "upload") {
        const audio = files.filter((f) => !f.originalname.endsWith(".json"));
        const sidecars = new Map(
          files
            .filter((f) => f.originalname.endsWith(".json"))
            .map((f) => [f.originalname, f.buffer]),
        );
        if (audio.length === 0) {
          return res.status(400).json({
            message:
              "voiceSource=upload needs at least one audio file in 'voices'",
          });
        }
        // Generated speech must reach the app labeled. A missing sidecar is
        // only acceptable for genuine recordings, and only when said so.
        const unlabeled = audio.filter(
          (f) => !sidecars.has(`${f.originalname}.json`),
        );
        if (unlabeled.length && !flag("humanRecorded")) {
          return res.status(400).json({
            message:
              "Each audio file needs its '<name>.json' AI-disclosure sidecar (from npm run voice:generate:seeds). " +
              "For real human recordings, send humanRecorded=true.",
            data: { missingSidecar: unlabeled.map((f) => f.originalname) },
          });
        }
        voiceClips = await prepareVoiceClipsFromBuffers(
          prisma,
          audio.map((f) => ({
            name: f.originalname,
            buffer: f.buffer,
            mimetype: f.mimetype,
            sidecar: sidecars.get(`${f.originalname}.json`),
          })),
        );
        if (voiceClips.length === 0) {
          return res.status(422).json({
            message:
              "None of the uploaded voice files could be processed (check the type and S3 config).",
          });
        }
      } else if (voiceSource === "bundled") {
        voiceClips = await prepareVoiceClips(prisma, BLACKPINK_VOICE_DIR);
      } else if (voiceSource === "existing") {
        const wanted = String(req.body?.voiceFileIds ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const all = await findSeededVoiceClips(prisma);
        voiceClips = wanted.length
          ? all.filter((c) => wanted.includes(c.fileId))
          : all;
        if (wanted.length && voiceClips.length !== wanted.length) {
          return res.status(400).json({
            message:
              "Some voiceFileIds are not seeded voice clips (see GET /v1/admin/seed/voices)",
          });
        }
      } else if (voiceSource !== "none") {
        return res.status(400).json({
          message:
            "voiceSource must be one of: bundled, upload, existing, none",
        });
      }

      const result = await seedBlackpinkBroome(prisma, {
        withChat: flag("withChat"),
        withLinks: flag("withLinks"),
        adopt: flag("adopt"),
        voiceClips,
      });

      return res.json({
        message: `Seeded "BLACKPINK Broome"`,
        data: {
          ...result,
          voiceSource,
          voiceClips: voiceClips.map((c) => ({
            fileId: c.fileId,
            filename: c.label,
            aiGenerated: Boolean(c.synthetic),
          })),
        },
      });
    } catch (error: any) {
      // The seeder refuses (rather than guesses) when e.g. a same-named
      // community exists that it did not create — surface that as a 409.
      const conflict = /already exists and was not made by this seeder/.test(
        error?.message ?? "",
      );
      return res
        .status(conflict ? 409 : 500)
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
