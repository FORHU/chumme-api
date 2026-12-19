import Joi from "joi";
import { Prisma } from "@prisma/client";
import { prisma } from "../utils/prisma";
import logger from "../utils/logger";
import {
  isReactionEmoji,
  MAX_DISTINCT_REACTIONS,
  MAX_REACTIONS_PER_USER,
} from "./room-message-reaction.service";
import {
  ensurePersonas,
  PERSONA_EMAIL_DOMAIN,
  PERSONAS,
  uuidV5,
} from "../../prisma/seeders/roomChat.seeder";

/**
 * Seeds one community (its rooms, posts, comments and reactions) from JSON, so
 * demo data can be added through the API instead of a shell on the server.
 *
 * Only ever adds. Every row's id is a UUIDv5 of the keys in the JSON, so
 * sending the same JSON again adds nothing, and adding lines to it adds only
 * those. Rows that exist are never edited or deleted.
 *
 * Posts are written by the synthetic `@chumme.local` personas of
 * roomChat.seeder, which community metrics already leave out.
 */

/** Fixed, so ids are stable across servers and runs. Never change. */
const NAMESPACE = "5eedc0de-7a11-4c2a-9b7e-c0331175eed0";
const MARKER = "[seeded:api]";

const MAX_ROOMS = 20;
const MAX_MESSAGES = 500;
const ONE_YEAR_MINUTES = 525_600;

const PERSONA_USERNAMES: string[] = PERSONAS.map((p) => p.username);

export type SeedMessage = {
  key: string;
  author: string;
  text: string;
  minutesAgo: number;
  replyTo?: string;
  reactions: { author: string; emoji: string }[];
};

export type CommunitySeed = {
  dryRun: boolean;
  community: {
    key: string;
    name: string;
    note?: string;
    traits: "COMMUNITIES" | "ENTERTAINMENT";
    countries: string[];
    location?: { lat: number; lng: number };
    emojiIcon: string;
    color: string;
    tags: string[];
    keywords: string[];
  };
  rooms: {
    key: string;
    name: string;
    note?: string;
    messages: SeedMessage[];
  }[];
};

const key = Joi.string()
  .pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(60)
  .required()
  .messages({
    "string.pattern.base":
      "{{#label}} must be lowercase letters, numbers and dashes",
  });
const persona = Joi.string()
  .valid(...PERSONA_USERNAMES)
  .required()
  .messages({
    "any.only":
      "{{#label}} is not a seeded fan account (see GET /admin/seed/personas)",
  });
const words = Joi.array().items(Joi.string().trim().max(60)).max(30);

const schema = Joi.object({
  // Writing has to be asked for.
  dryRun: Joi.boolean().default(true),
  community: Joi.object({
    key,
    name: Joi.string().trim().min(1).max(100).required(),
    note: Joi.string().trim().max(500),
    traits: Joi.string()
      .valid("COMMUNITIES", "ENTERTAINMENT")
      .default("COMMUNITIES"),
    countries: Joi.array()
      .items(Joi.string().pattern(/^[A-Z]{2}$/))
      .max(30)
      .default([]),
    location: Joi.object({
      lat: Joi.number().min(-90).max(90).required(),
      lng: Joi.number().min(-180).max(180).required(),
    }),
    emojiIcon: Joi.string().max(16).default(""),
    color: Joi.string()
      .pattern(/^#[0-9A-Fa-f]{6}$/)
      .default("#F7A7BB"),
    tags: words.default([]),
    keywords: words.default([]),
  }).required(),
  rooms: Joi.array()
    .items(
      Joi.object({
        key,
        name: Joi.string().trim().min(1).max(100).required(),
        note: Joi.string().trim().max(500),
        messages: Joi.array()
          .items(
            Joi.object({
              key,
              author: persona,
              text: Joi.string().trim().min(1).max(2000).required(),
              minutesAgo: Joi.number().min(0).max(ONE_YEAR_MINUTES).required(),
              replyTo: Joi.string(),
              reactions: Joi.array()
                .items(
                  Joi.object({
                    author: persona,
                    emoji: Joi.string().required(),
                  }),
                )
                .max(100)
                .default([]),
            }),
          )
          .default([]),
      }),
    )
    .min(1)
    .max(MAX_ROOMS)
    .required(),
});

/** A refusal the caller can act on; `details` lists every problem found. */
export class SeedError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly details?: string[],
  ) {
    super(message);
    this.name = "SeedError";
  }
}

/** Checks the JSON and turns it into rows. Touches no database. */
export function planCommunitySeed(body: unknown) {
  const { error, value } = schema.validate(body ?? {}, { abortEarly: false });
  if (error) {
    throw new SeedError(
      "The seed JSON is not valid. Nothing was written.",
      400,
      error.details.map((d) => d.message),
    );
  }
  const seed = value as CommunitySeed;
  const id = (...parts: string[]) =>
    uuidV5([seed.community.key, ...parts].join("\u0000"), NAMESPACE);

  const problems: string[] = [];
  const roomKeys = new Set<string>();
  let total = 0;

  const rooms = seed.rooms.map((room) => {
    if (roomKeys.has(room.key)) {
      problems.push(`room "${room.key}" appears twice`);
    }
    roomKeys.add(room.key);
    total += room.messages.length;

    const roomId = id("room", room.key);
    const members = new Set<string>();
    const byKey = new Map<string, { depth: number; minutesAgo: number }>();

    const messages = room.messages.map((m) => {
      const where = `${room.key}/${m.key}`;
      const messageId = id("message", room.key, m.key);
      if (byKey.has(m.key)) problems.push(`${where}: key is used twice`);

      const parent = m.replyTo ? byKey.get(m.replyTo) : undefined;
      if (m.replyTo && !parent) {
        problems.push(
          `${where}: replyTo "${m.replyTo}" is not an earlier message in this room`,
        );
      } else if (parent && m.minutesAgo > parent.minutesAgo) {
        problems.push(`${where}: is older than the message it replies to`);
      }

      const seen = new Set<string>();
      const perAuthor = new Map<string, number>();
      for (const r of m.reactions) {
        const reaction = `${r.author} ${r.emoji}`;
        if (!isReactionEmoji(r.emoji)) {
          problems.push(`${where}: "${r.emoji}" is not a single emoji`);
        }
        if (seen.has(reaction)) {
          problems.push(`${where}: reaction ${reaction} appears twice`);
        }
        seen.add(reaction);
        const count = (perAuthor.get(r.author) ?? 0) + 1;
        perAuthor.set(r.author, count);
        if (count === MAX_REACTIONS_PER_USER + 1) {
          problems.push(
            `${where}: ${r.author} has more than ${MAX_REACTIONS_PER_USER} reactions`,
          );
        }
        members.add(r.author);
      }
      if (
        new Set(m.reactions.map((r) => r.emoji)).size > MAX_DISTINCT_REACTIONS
      ) {
        problems.push(
          `${where}: more than ${MAX_DISTINCT_REACTIONS} different emojis`,
        );
      }

      members.add(m.author);
      const depth = parent ? parent.depth + 1 : 0;
      byKey.set(m.key, { depth, minutesAgo: m.minutesAgo });

      return {
        id: messageId,
        author: m.author,
        text: m.text,
        minutesAgo: m.minutesAgo,
        depth,
        parentId: m.replyTo ? id("message", room.key, m.replyTo) : undefined,
        reactions: m.reactions.map((r) => ({
          id: id("reaction", room.key, m.key, r.author, r.emoji),
          ...r,
        })),
      };
    });

    return {
      id: roomId,
      name: room.name,
      note: room.note,
      messages,
      members: [...members].map((username) => ({
        id: id("member", room.key, username),
        username,
      })),
      oldestMinutesAgo: Math.max(0, ...messages.map((m) => m.minutesAgo)),
    };
  });

  if (total > MAX_MESSAGES) {
    problems.push(
      `${total} messages is over the limit of ${MAX_MESSAGES} per request; send the rest separately`,
    );
  }
  if (problems.length) {
    throw new SeedError(
      "The seed JSON is not valid. Nothing was written.",
      400,
      problems,
    );
  }

  return {
    dryRun: seed.dryRun,
    community: seed.community,
    categoryId: id("community"),
    designId: id("design"),
    rooms,
  };
}

type Plan = ReturnType<typeof planCommunitySeed>;
type Db = Prisma.TransactionClient;

export default class CommunitySeedSvc {
  static personas() {
    return PERSONAS.map(({ username, name, nationality }) => ({
      username,
      name,
      nationality,
    }));
  }

  /** Adds what's missing, or with `dryRun` only says what that would be. */
  static async seedCommunity(body: unknown, adminId: string) {
    const plan = planCommunitySeed(body);
    const base = {
      dryRun: plan.dryRun,
      communityId: plan.categoryId,
      rooms: plan.rooms.map((r) => ({ id: r.id, name: r.name })),
    };

    // Before the personas are created, so a refusal writes nothing at all.
    const added = await this.missing(prisma, plan);
    if (plan.dryRun) return { ...base, added };

    const userIds = await this.personaIds(plan);
    const written = await prisma.$transaction(
      (tx) => this.write(tx, plan, userIds, adminId),
      { maxWait: 10_000, timeout: 60_000 },
    );
    logger.info("[CommunitySeed] Seeded from the API", {
      adminId,
      community: plan.community.key,
      added: written,
    });
    return { ...base, added: written };
  }

  /** How many planned rows don't exist yet. Refuses if the plan can't apply. */
  private static async missing(db: Db, plan: Plan) {
    const roomIds = plan.rooms.map((r) => r.id);
    const messages = plan.rooms.flatMap((r) => r.messages);
    const reactionIds = messages.flatMap((m) => m.reactions.map((r) => r.id));

    const community = await db.chummeCategory.findUnique({
      where: { id: plan.categoryId },
      select: { deletedAt: true },
    });
    if (community?.deletedAt) {
      throw new SeedError(
        `Community "${plan.community.key}" was seeded before and then deleted. Use a new key to seed it again.`,
        409,
      );
    }
    if (!community) {
      const sameName = await db.chummeCategory.findFirst({
        where: {
          name: { equals: plan.community.name, mode: "insensitive" },
          deletedAt: null,
        },
        select: { id: true },
      });
      if (sameName) {
        throw new SeedError(
          `A community named "${plan.community.name}" already exists and was not made with this key.`,
          409,
        );
      }
    }

    const rooms = await db.chummeSubCategory.findMany({
      where: { id: { in: roomIds } },
      select: { name: true, deletedAt: true },
    });
    const deleted = rooms.filter((r) => r.deletedAt);
    if (deleted.length) {
      throw new SeedError(
        "Some rooms were seeded before and then deleted. Remove them from the JSON or give them new keys.",
        409,
        deleted.map((r) => r.name),
      );
    }

    const haveMessages = await db.roomMessage.count({
      where: { id: { in: messages.map((m) => m.id) } },
    });
    const haveReactions = await db.roomMessageReaction.count({
      where: { id: { in: reactionIds } },
    });
    return {
      communities: community ? 0 : 1,
      rooms: roomIds.length - rooms.length,
      messages: messages.length - haveMessages,
      reactions: reactionIds.length - haveReactions,
    };
  }

  /** Account ids by username, creating any seeded account that's missing. */
  private static async personaIds(plan: Plan) {
    const usernames = new Set(
      plan.rooms.flatMap((r) => r.members.map((m) => m.username)),
    );
    if (usernames.size === 0) return new Map<string, string>();

    await ensurePersonas(prisma);
    // A real person may hold one of these usernames: never post as them.
    const accounts = await prisma.user.findMany({
      where: {
        username: { in: [...usernames] },
        email: { endsWith: PERSONA_EMAIL_DOMAIN },
      },
      select: { id: true, username: true },
    });
    const ids = new Map(accounts.map((a) => [a.username, a.id]));
    const taken = [...usernames].filter((u) => !ids.has(u));
    if (taken.length) {
      throw new SeedError(
        "Some usernames belong to real accounts here. Use other authors.",
        409,
        taken,
      );
    }
    return ids;
  }

  private static async write(
    tx: Db,
    plan: Plan,
    userIds: Map<string, string>,
    adminId: string,
  ) {
    // Two requests for one community take turns.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${plan.categoryId}))`;
    const added = await this.missing(tx, plan);

    const { community } = plan;
    if (added.communities) {
      await tx.chummeCategoryDesign.create({
        data: {
          id: plan.designId,
          name: `${community.name} Design`,
          // The globe reads x as longitude and y as latitude.
          position: community.location
            ? { x: community.location.lng, y: community.location.lat }
            : {},
          colorSet: {
            primary: community.color,
            secondary: "#000000",
            border: community.color,
          },
          sizeSet: { radius: 4, maxRadius: 90 },
          border: { width: 2, color: "#000", style: "solid" },
          shadow: { x: 0, y: 2, blur: 8, color: "#888" },
          capacity: 100_000,
          tags: community.tags,
          emojiIcon: community.emojiIcon,
          metaData: { seededBy: MARKER, seedKey: community.key },
        },
      });
      await tx.chummeCategory.create({
        data: {
          id: plan.categoryId,
          name: community.name,
          note: community.note,
          chummeTraits: community.traits,
          targetCountries: community.countries,
          discoveryKeywords: community.keywords,
          ownerId: adminId,
          chummeVisualDesignId: plan.designId,
        },
      });
    }

    const existingRooms = new Set(
      (
        await tx.chummeSubCategory.findMany({
          where: { id: { in: plan.rooms.map((r) => r.id) } },
          select: { id: true },
        })
      ).map((r) => r.id),
    );
    const newRooms = plan.rooms.filter((r) => !existingRooms.has(r.id));
    await tx.chummeSubCategory.createMany({
      data: newRooms.map((room) => ({
        id: room.id,
        name: room.name,
        note: room.note,
        chummeCategoryId: plan.categoryId,
        chummeTraits: community.traits,
        targetCountries: community.countries,
        discoveryKeywords: community.keywords,
        ownerId: adminId,
      })),
    });

    // A second back, so nothing is dated ahead of the reader's clock.
    const now = Date.now() - 1000;
    const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);
    const userId = (username: string) => userIds.get(username)!;

    await tx.roomUserChat.createMany({
      data: [
        ...newRooms.map((room) => ({
          userId: adminId,
          chummeSubCategoryId: room.id,
          userChatRole: "ADMIN" as const,
        })),
        ...plan.rooms.flatMap((room) =>
          room.members.map((m) => ({
            id: m.id,
            userId: userId(m.username),
            chummeSubCategoryId: room.id,
            joinedAt: at(room.oldestMinutesAgo + 24 * 60),
          })),
        ),
      ],
      skipDuplicates: true,
    });

    // Parents before replies, for the parentMessageId foreign key.
    const messages = plan.rooms.flatMap((room) =>
      room.messages.map((m) => ({ ...m, roomId: room.id })),
    );
    const maxDepth = Math.max(0, ...messages.map((m) => m.depth));
    for (let depth = 0; depth <= maxDepth; depth++) {
      await tx.roomMessage.createMany({
        data: messages
          .filter((m) => m.depth === depth)
          .map((m) => ({
            id: m.id,
            chummeSubCategoryId: m.roomId,
            authorId: userId(m.author),
            content: m.text,
            createdAt: at(m.minutesAgo),
            parentMessageId: m.parentId,
          })),
        skipDuplicates: true,
      });
    }
    await tx.roomMessageReaction.createMany({
      data: messages.flatMap((m) =>
        m.reactions.map((r) => ({
          id: r.id,
          messageId: m.id,
          userId: userId(r.author),
          emoji: r.emoji,
          createdAt: at(m.minutesAgo),
        })),
      ),
      skipDuplicates: true,
    });

    await this.raisePopulation(tx, plan);
    return added;
  }

  /** Rows added directly skip the join that counts members. Only raises. */
  private static async raisePopulation(tx: Db, plan: Plan) {
    for (const room of plan.rooms) {
      const count = await tx.roomUserChat.count({
        where: { chummeSubCategoryId: room.id },
      });
      await tx.chummeSubCategory.updateMany({
        where: { id: room.id, populationCount: { lt: count } },
        data: { populationCount: count },
      });
    }
    const members = await tx.roomUserChat.groupBy({
      by: ["userId"],
      where: { chummeSubCategory: { chummeCategoryId: plan.categoryId } },
    });
    await tx.chummeCategory.updateMany({
      where: { id: plan.categoryId, populationCount: { lt: members.length } },
      data: { populationCount: members.length },
    });
  }
}
