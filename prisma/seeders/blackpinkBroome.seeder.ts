import { Prisma, PrismaClient } from "@prisma/client";
import fs from "fs";
import path from "path";
import { seedAssetPath } from "./assetPath";
import type { VoiceClip } from "./voiceNotes";
import { ARTISTS_DATA } from "./chummeArtists.seeder";
import { ALBUMS_DATA } from "./musicAlbums.seeder";
import { PERSONA_DATA, PERSONA_FILE_DATA } from "./chummeArtistPersona.seeder";
import {
  classify,
  DISABLED_PLATFORMS,
  type LinkPlatform,
} from "./roomLinks.seeder";
import {
  ensurePersonas,
  PERSONA_EMAIL_DOMAIN,
  PERSONAS,
  seedFrom,
  uuidV5,
} from "./roomChat.seeder";
import { BLACKPINK_CHAT } from "./blackpinkChat.data";

/**
 * One hand-placed community: "BLACKPINK Broome", pinned on Broome, Western
 * Australia, carrying only the BLACKPINK items the other seeders already define.
 *
 * Nothing BLACKPINK-specific is restated here. The artist, album, personas and
 * curated links are filtered out of the existing seed data
 * (chummeArtists / musicAlbums / chummeArtistPersona seeders and
 * seed-assets/social-links.json), so editing those keeps this in step.
 *
 * Placement: ChummeCategory has no lat/lng columns, only `targetCountries`
 * (country level). The globe reads the exact point from the visual design's
 * `position` JSON, `{ x: longitude, y: latitude }` — the same field the
 * hand-made city communities in chummeCategory.seeder use — so Broome is
 * placed exactly, and `targetCountries: ["AU"]` covers country filters.
 *
 * Optional chat (`withChat`) comes from blackpinkChat.data.ts and is written by
 * the synthetic `@chumme.local` personas from roomChat.seeder.
 *
 * Every row this creates carries BLACKPINK_BROOME_MARKER in its note or has a
 * UUIDv5 id derived here, and `purgeBlackpinkBroome` removes only those rows.
 * Shared rows (artist, album, personas, files, persona users) are upserted with
 * the same values their own seeders write, and are never deleted by the purge.
 */

/** Tags seeded rows for identification and cleanup. Do not change casually. */
export const BLACKPINK_BROOME_MARKER = "[seeded:blackpink-broome]";

const NAMESPACE = "b1ac0f1e-5e6d-4c2a-9b7e-0b1000e00001";

export const BLACKPINK_COMMUNITY_NAME = "BLACKPINK Broome";

export const BROOME = {
  city: "Broome",
  region: "Western Australia",
  country: "AU",
  lat: -17.9614,
  lng: 122.2359,
} as const;

/** The group itself, in the spellings the seed data and users use. */
const GROUP_PATTERN = /black\s*pink|블랙핑크/i;
/** Members. Only applied to persona data: on URLs "jisoo" matched a BTS fan account. */
const MEMBER_PATTERN =
  /(?:^|[^\p{L}])(jisoo|jennie|ros[eé]|lisa|lalisa)(?:$|[^\p{L}])/iu;

export function isBlackpink(text: string | null | undefined): boolean {
  return Boolean(text) && GROUP_PATTERN.test(text as string);
}

const LINKS_FILE = path.resolve(__dirname, "../seed-assets/social-links.json");

type CuratedLink = { url: string; platform: LinkPlatform; caption?: string };

function loadBlackpinkLinks() {
  const usable: CuratedLink[] = [];
  const skipped: { url: string; reason: string }[] = [];
  if (!fs.existsSync(LINKS_FILE)) return { usable, skipped };

  const raw = JSON.parse(fs.readFileSync(LINKS_FILE, "utf8")) as {
    rooms?: Record<string, unknown>;
  };

  for (const [key, entries] of Object.entries(raw.rooms ?? {})) {
    if (!isBlackpink(key) || !Array.isArray(entries)) continue;
    for (const entry of entries) {
      const url = (
        typeof entry === "string" ? entry : (entry as { url?: string })?.url
      )?.trim();
      const caption =
        typeof entry === "object" && entry
          ? (entry as { caption?: string }).caption
          : undefined;
      if (!url) continue;
      const platform = classify(url);
      if (!platform)
        skipped.push({ url, reason: "app can't preview this URL shape" });
      else if (DISABLED_PLATFORMS.has(platform))
        skipped.push({
          url,
          reason: `${platform} disabled in roomLinks.seeder`,
        });
      else usable.push({ url, platform, caption });
    }
  }
  return { usable, skipped };
}

/**
 * Everything BLACKPINK in the existing seed data. Pure: reads code and the
 * JSON asset only, never the database, so `--dry-run` can print it safely.
 */
export function planBlackpinkBroome() {
  const artists = ARTISTS_DATA.filter((a) => isBlackpink(a.name));
  const artistIds = new Set(artists.map((a) => a.id));

  const albums = ALBUMS_DATA.filter(
    (a) => artistIds.has(a.musicArtistId) || isBlackpink(a.album),
  );

  const personas = PERSONA_DATA.filter(
    (p) =>
      /^blackpink-/i.test(p.persona) ||
      (isBlackpink(p.persona) && MEMBER_PATTERN.test(p.name)),
  );
  const personaFileIds = new Set(
    personas
      .flatMap((p) => [p.imagePathId, p.audioPathId, p.videoPathId])
      .filter(Boolean),
  );
  const personaFiles = PERSONA_FILE_DATA.filter((f) =>
    personaFileIds.has(f.id),
  );

  const links = loadBlackpinkLinks();

  const channelId = [...new Set(artists.flatMap((a) => a.channelId))];

  const rooms = [
    {
      key: "lounge",
      name: "BLACKPINK Lounge",
      note: "Blinks of Broome: everything BLACKPINK.",
    },
    ...personas.map((p) => ({
      key: p.persona,
      name: `BLACKPINK ${p.name} Room`,
      note: `For ${p.name} stans.`,
    })),
  ].map((r) => ({
    ...r,
    id: uuidV5(`blackpink-broome:sub:${r.key}`, NAMESPACE),
  }));

  return {
    artists,
    albums,
    personas,
    personaFiles,
    links: links.usable,
    skippedLinks: links.skipped,
    channelId,
    rooms,
    categoryId: uuidV5("blackpink-broome:category", NAMESPACE),
    designId: uuidV5("blackpink-broome:design", NAMESPACE),
  };
}

type BlackpinkPlan = ReturnType<typeof planBlackpinkBroome>;

function linkMessageId(url: string) {
  return uuidV5(`blackpink-broome:link:${url}`, NAMESPACE);
}

function chatMessageId(roomKey: string, lineKey: string) {
  return uuidV5(`blackpink-broome:chat:${roomKey}:${lineKey}`, NAMESPACE);
}

const PERSONA_USERNAMES = new Set<string>(PERSONAS.map((p) => p.username));

export type PlannedChatMessage = {
  id: string;
  roomKey: string;
  roomId: string;
  key: string;
  author: string;
  content: string;
  minutesAgo: number;
  parentId?: string;
  /** 0 for top-level, parent's depth + 1 for replies. Drives insert order. */
  depth: number;
  reactions: { author: string; emoji: string }[];
};

export type PlannedChatRoom = {
  key: string;
  id: string;
  name: string;
  topLevel: number;
  replies: number;
  reactions: number;
  /** Usernames that post or react here; each gets a MEMBER row. */
  members: string[];
  oldestMinutesAgo: number;
};

/**
 * Validate BLACKPINK_CHAT against the plan and turn it into rows. Pure (no
 * database), so `--dry-run --with-chat` runs exactly this. The seeder refuses
 * to write anything while `errors` is non-empty.
 */
export function planBlackpinkChat(plan: BlackpinkPlan = planBlackpinkBroome()) {
  const errors: string[] = [];
  const roomsByKey = new Map(plan.rooms.map((r) => [r.key, r]));
  const messages: PlannedChatMessage[] = [];
  const rooms: PlannedChatRoom[] = [];

  for (const [roomKey, lines] of Object.entries(BLACKPINK_CHAT)) {
    const room = roomsByKey.get(roomKey);
    if (!room) {
      errors.push(
        `unknown room key "${roomKey}" (known: ${plan.rooms.map((r) => r.key).join(", ")})`,
      );
      continue;
    }

    const byKey = new Map<string, PlannedChatMessage>();
    const members = new Set<string>();
    const summary: PlannedChatRoom = {
      key: roomKey,
      id: room.id,
      name: room.name,
      topLevel: 0,
      replies: 0,
      reactions: 0,
      members: [],
      oldestMinutesAgo: 0,
    };

    lines.forEach((line, i) => {
      const where = `${roomKey}[${i}] "${line.key}"`;

      if (!line.key) errors.push(`${where}: missing key`);
      if (byKey.has(line.key)) {
        errors.push(`${where}: duplicate key in this room`);
        return;
      }
      if (!PERSONA_USERNAMES.has(line.author)) {
        errors.push(
          `${where}: unknown author "${line.author}" (not a roomChat.seeder persona)`,
        );
      }
      if (!Number.isFinite(line.minutesAgo) || line.minutesAgo < 0) {
        errors.push(`${where}: minutesAgo must be a number >= 0`);
      }

      let parent: PlannedChatMessage | undefined;
      if (line.replyTo !== undefined) {
        parent = byKey.get(line.replyTo);
        if (!parent) {
          errors.push(
            `${where}: replyTo "${line.replyTo}" is not an earlier line in this room`,
          );
        } else if (line.minutesAgo > parent.minutesAgo) {
          errors.push(
            `${where}: reply is older than its parent "${parent.key}" (minutesAgo ${line.minutesAgo} > ${parent.minutesAgo})`,
          );
        }
      }

      let content = line.text ?? "";
      if (line.linkSlot !== undefined) {
        const link = Number.isInteger(line.linkSlot)
          ? plan.links[line.linkSlot]
          : undefined;
        if (!link) {
          errors.push(
            `${where}: linkSlot ${line.linkSlot} out of range (${plan.links.length} usable links, 0..${plan.links.length - 1})`,
          );
        } else {
          content = content ? `${content} ${link.url}` : link.url;
        }
      }
      if (!content.trim()) errors.push(`${where}: empty text`);

      const reactions = line.reactions ?? [];
      const reactionKeys = new Set<string>();
      for (const r of reactions) {
        if (!PERSONA_USERNAMES.has(r.author)) {
          errors.push(
            `${where}: unknown reaction author "${r.author}" (not a roomChat.seeder persona)`,
          );
        }
        // RoomMessageReaction is unique on (messageId, userId, emoji).
        const rk = `${r.author}\u0000${r.emoji}`;
        if (reactionKeys.has(rk)) {
          errors.push(`${where}: duplicate reaction ${r.author} ${r.emoji}`);
        }
        reactionKeys.add(rk);
        members.add(r.author);
      }

      const msg: PlannedChatMessage = {
        id: chatMessageId(roomKey, line.key),
        roomKey,
        roomId: room.id,
        key: line.key,
        author: line.author,
        content,
        minutesAgo: line.minutesAgo,
        parentId: parent?.id,
        depth: parent ? parent.depth + 1 : 0,
        reactions,
      };
      byKey.set(line.key, msg);
      messages.push(msg);
      members.add(line.author);

      if (parent) summary.replies += 1;
      else summary.topLevel += 1;
      summary.reactions += reactions.length;
      summary.oldestMinutesAgo = Math.max(
        summary.oldestMinutesAgo,
        line.minutesAgo,
      );
    });

    summary.members = [...members];
    rooms.push(summary);
  }

  return { messages, rooms, errors };
}

/**
 * Every RoomMessage id this seeder can ever have written: one per curated link
 * (usable or skipped, in case a platform was enabled when it ran) plus one per
 * line in BLACKPINK_CHAT. Computed from code and assets, never from the DB.
 */
function seededMessageIds(plan: BlackpinkPlan): string[] {
  const ids = new Set<string>();
  for (const link of [...plan.links, ...plan.skippedLinks]) {
    ids.add(linkMessageId(link.url));
  }
  for (const [roomKey, lines] of Object.entries(BLACKPINK_CHAT)) {
    for (const line of lines) ids.add(chatMessageId(roomKey, line.key));
  }
  return [...ids];
}

/** Every persona username BLACKPINK_CHAT posts or reacts as. */
function chatUsernames(): string[] {
  const names = new Set<string>();
  for (const lines of Object.values(BLACKPINK_CHAT)) {
    for (const line of lines) {
      names.add(line.author);
      for (const r of line.reactions ?? []) names.add(r.author);
    }
  }
  return [...names];
}

async function findSystemUser(prisma: PrismaClient) {
  return (
    (await prisma.user.findFirst({ where: { email: "aiforhu@gmail.com" } })) ??
    (await prisma.user.findFirst({ orderBy: { createdAt: "asc" } }))
  );
}

export type BlackpinkBroomeOptions = {
  /** Take over an existing "BLACKPINK Broome" community this seeder did not create. */
  adopt?: boolean;
  /** Post the curated BLACKPINK links into the lounge as the system user. */
  withLinks?: boolean;
  /**
   * Post the scripted chat from blackpinkChat.data.ts as the synthetic
   * `@chumme.local` personas (who become MEMBERs of the rooms they use).
   */
  withChat?: boolean;
  /**
   * Voice notes to post as new messages, one per clip. A clip goes to the room
   * whose key its label starts with (`blackpink-lisa-…` → the Lisa room);
   * anything else lands in the lounge. See `seedBlackpinkVoices`.
   */
  voiceClips?: VoiceClip[];
};

export type BlackpinkBroomeResult = {
  communityId: string;
  rooms: { id: string; name: string }[];
  voiceNotes: { added: number; total: number; byRoom: Record<string, number> };
};

/** Clips generated for this community by `npm run voice:generate:seeds`. */
export const BLACKPINK_VOICE_DIR = seedAssetPath("voice", "blackpink");

export async function seedBlackpinkBroome(
  prisma: PrismaClient,
  options: BlackpinkBroomeOptions = {},
): Promise<BlackpinkBroomeResult> {
  console.log(
    `🖤💗 Seeding "${BLACKPINK_COMMUNITY_NAME}" at ${BROOME.city}, ${BROOME.region}...`,
  );
  const plan = planBlackpinkBroome();

  if (plan.artists.length === 0) {
    throw new Error(
      "No BLACKPINK artist in chummeArtists.seeder — nothing to attach.",
    );
  }

  // Validate the chat script before touching the database at all.
  const chat = options.withChat ? planBlackpinkChat(plan) : null;
  if (chat && chat.errors.length > 0) {
    throw new Error(
      `blackpinkChat.data.ts is invalid, nothing written:\n  - ${chat.errors.join("\n  - ")}`,
    );
  }

  const systemUser = await findSystemUser(prisma);
  if (!systemUser) {
    throw new Error(
      "No users found to own the community. Run the user seeder first.",
    );
  }

  // Upsert by name, matching the create endpoint's case-insensitive check.
  const existing = await prisma.chummeCategory.findFirst({
    where: {
      name: { equals: BLACKPINK_COMMUNITY_NAME, mode: "insensitive" },
      deletedAt: null,
    },
  });
  if (
    existing &&
    !existing.note?.startsWith(BLACKPINK_BROOME_MARKER) &&
    !options.adopt
  ) {
    throw new Error(
      `A "${existing.name}" community (${existing.id}) already exists and was not made by this seeder. ` +
        "Re-run with --adopt to move it to Broome and re-scope it to BLACKPINK.",
    );
  }

  // 1. Shared rows, written with the same values their own seeders use.
  for (const artist of plan.artists) {
    await prisma.chummeArtist.upsert({
      where: { id: artist.id },
      update: { ...artist, isDeleted: false },
      create: { ...artist, isDeleted: false },
    });
  }
  for (const album of plan.albums) {
    await prisma.musicAlbum.upsert({
      where: { id: album.id },
      update: album,
      create: album,
    });
  }
  for (const file of plan.personaFiles) {
    await prisma.file.upsert({
      where: { id: file.id },
      update: file,
      create: file,
    });
  }
  for (const persona of plan.personas) {
    await prisma.chummeArtistPersona.upsert({
      where: { id: persona.id },
      update: persona,
      create: persona,
    });
  }
  console.log(
    `✅ Shared rows: ${plan.artists.length} artist, ${plan.albums.length} album, ${plan.personas.length} personas, ${plan.personaFiles.length} persona files`,
  );

  // 2. The community and its design (the design carries the exact point).
  const artistLinks = plan.artists.map((a) => ({ id: a.id }));
  const note = `${BLACKPINK_BROOME_MARKER} ${BROOME.city}, ${BROOME.region}, ${BROOME.country}`;
  const design = {
    position: { x: BROOME.lng, y: BROOME.lat },
    colorSet: { primary: "#F7A7BB", secondary: "#000000", border: "#F7A7BB" },
    sizeSet: { radius: 4, maxRadius: 90 },
    border: { width: 2, color: "#000", style: "solid" },
    shadow: { x: 0, y: 2, blur: 8, color: "#888" },
    opacity: 1,
    capacity: 100000,
    status: "active",
    tags: ["BLACKPINK", "K-Pop", "Broome", "Australia"],
    emojiIcon: "🖤",
    metaData: {
      seededBy: BLACKPINK_BROOME_MARKER,
      place: BROOME,
      artistIds: plan.artists.map((a) => a.id),
      albumIds: plan.albums.map((a) => a.id),
      artistPersonaIds: plan.personas.map((p) => p.id),
    },
  };
  const categoryData = {
    name: BLACKPINK_COMMUNITY_NAME,
    note,
    isAd: false,
    visibility: "PUBLIC" as const,
    chummeTraits: "COMMUNITIES" as const,
    targetCountries: [BROOME.country],
    channelId: plan.channelId,
    discoveryKeywords: [
      "blackpink",
      "black pink",
      "블랙핑크",
      "blink",
      "k-pop",
      "kpop",
      ...plan.personas.map((p) => p.name.toLowerCase()),
      "broome",
      "western australia",
    ],
  };

  let categoryId: string;
  if (existing) {
    categoryId = existing.id;
    if (existing.chummeVisualDesignId) {
      await prisma.chummeCategoryDesign.update({
        where: { id: existing.chummeVisualDesignId },
        data: design,
      });
    } else {
      const created = await prisma.chummeCategoryDesign.upsert({
        where: { id: plan.designId },
        update: design,
        create: {
          id: plan.designId,
          name: `${BLACKPINK_COMMUNITY_NAME} Design`,
          ...design,
        },
      });
      await prisma.chummeCategory.update({
        where: { id: existing.id },
        data: { chummeVisualDesignId: created.id },
      });
    }
    await prisma.chummeCategory.update({
      where: { id: existing.id },
      data: {
        ...categoryData,
        // Only BLACKPINK: `set` drops any other artist linked earlier.
        chummeArtists: { set: artistLinks },
        // Keep a real owner if the community already had one.
        ownerId: existing.ownerId ?? systemUser.id,
      },
    });
    console.log(`♻️  Updated community ${categoryId}`);
  } else {
    await prisma.chummeCategoryDesign.upsert({
      where: { id: plan.designId },
      update: design,
      create: {
        id: plan.designId,
        name: `${BLACKPINK_COMMUNITY_NAME} Design`,
        ...design,
      },
    });
    const created = await prisma.chummeCategory.create({
      data: {
        id: plan.categoryId,
        ...categoryData,
        ownerId: systemUser.id,
        chummeVisualDesignId: plan.designId,
        chummeArtists: { connect: artistLinks },
      },
    });
    categoryId = created.id;
    console.log(`✅ Created community ${categoryId}`);
  }

  // 3. Rooms: a lounge plus one per BLACKPINK persona. Names contain
  // "BLACKPINK" so roomLinks.seeder's `rooms.BLACKPINK` group also matches them.
  for (const room of plan.rooms) {
    const data = {
      name: room.name,
      note: `${BLACKPINK_BROOME_MARKER} ${room.note}`,
      chummeCategoryId: categoryId,
      chummeTraits: "COMMUNITIES" as const,
      ownerId: systemUser.id,
      targetCountries: [BROOME.country],
      channelId: plan.channelId,
      discoveryKeywords: ["blackpink", "k-pop"],
    };
    await prisma.chummeSubCategory.upsert({
      where: { id: room.id },
      update: { ...data, deletedAt: null, chummeArtists: { set: artistLinks } },
      create: { id: room.id, ...data, chummeArtists: { connect: artistLinks } },
    });
  }
  console.log(`✅ Rooms: ${plan.rooms.map((r) => r.name).join(", ")}`);

  // 4. Optional: share the curated BLACKPINK clips in the lounge.
  if (options.withLinks && plan.links.length > 0) {
    const lounge = plan.rooms[0];
    await prisma.roomUserChat.upsert({
      where: {
        userId_chummeSubCategoryId: {
          userId: systemUser.id,
          chummeSubCategoryId: lounge.id,
        },
      },
      update: {},
      create: {
        userId: systemUser.id,
        chummeSubCategoryId: lounge.id,
        userChatRole: "ADMIN",
      },
    });
    const start = Date.now() - plan.links.length * 60 * 60 * 1000;
    const inserted = await prisma.roomMessage.createMany({
      data: plan.links.map((link, i) => ({
        id: linkMessageId(link.url),
        chummeSubCategoryId: lounge.id,
        authorId: systemUser.id,
        content: link.caption
          ? `${link.caption} ${link.url}`
          : `BLACKPINK on ${link.platform} 🖤💗 ${link.url}`,
        createdAt: new Date(start + i * 60 * 60 * 1000),
      })),
      skipDuplicates: true,
    });
    console.log(
      `✅ Lounge links: +${inserted.count} (of ${plan.links.length})`,
    );
  }

  // 5. Optional: the scripted fan chat, written by the synthetic personas.
  if (chat && chat.messages.length > 0) {
    await seedBlackpinkChat(prisma, chat);
  }

  // 6. Optional: voice notes, as new messages from the personas.
  const voiceNotes = options.voiceClips?.length
    ? await seedBlackpinkVoices(prisma, plan, options.voiceClips)
    : { added: 0, total: 0, byRoom: {} };

  if (options.withLinks || chat || voiceNotes.total > 0) {
    await raisePopulationCounts(
      prisma,
      plan.rooms.map((r) => r.id),
      categoryId,
    );
  }

  console.log(
    `🎉 "${BLACKPINK_COMMUNITY_NAME}" pinned at [${BROOME.lng}, ${BROOME.lat}] with ${plan.rooms.length} rooms.`,
  );

  return {
    communityId: categoryId,
    rooms: plan.rooms.map((r) => ({ id: r.id, name: r.name })),
    voiceNotes,
  };
}

function voiceMessageId(roomKey: string, fileId: string) {
  return uuidV5(`blackpink-broome:voice:${roomKey}:${fileId}`, NAMESPACE);
}

/**
 * Post each clip once as a voice note. Ids are UUIDv5s of (room, file), so a
 * re-run is a no-op and a new clip adds exactly one new message.
 *
 * The author is a `@chumme.local` persona — never a real user — preferring one
 * already a member of that room (e.g. from `withChat`). Otherwise a persona is
 * picked deterministically and joined as a MEMBER.
 */
async function seedBlackpinkVoices(
  prisma: PrismaClient,
  plan: BlackpinkPlan,
  clips: VoiceClip[],
) {
  const lounge = plan.rooms[0];
  // Longest key first, so "blackpink-lisa" wins over any shorter prefix.
  const byKeyLength = [...plan.rooms].sort((a, b) => b.key.length - a.key.length);
  const roomFor = (label: string) =>
    byKeyLength.find((r) => label.toLowerCase().startsWith(`${r.key}-`)) ??
    lounge;

  const personas = await ensurePersonas(prisma);
  const personaAccounts = (
    await prisma.user.findMany({
      where: {
        id: { in: personas.map((p) => p.id) },
        email: { endsWith: PERSONA_EMAIL_DOMAIN },
      },
      select: { id: true },
      orderBy: { id: "asc" },
    })
  ).map((u) => u.id);
  if (personaAccounts.length === 0) {
    throw new Error(`No ${PERSONA_EMAIL_DOMAIN} persona accounts to post voice notes as.`);
  }

  const grouped = new Map<string, { room: (typeof plan.rooms)[number]; clips: VoiceClip[] }>();
  for (const clip of [...clips].sort((a, b) => a.label.localeCompare(b.label))) {
    const room = roomFor(clip.label);
    const entry = grouped.get(room.key) ?? { room, clips: [] };
    entry.clips.push(clip);
    grouped.set(room.key, entry);
  }

  const now = Date.now();
  const messages: Prisma.RoomMessageCreateManyInput[] = [];
  const memberships: Prisma.RoomUserChatCreateManyInput[] = [];
  const byRoom: Record<string, number> = {};

  for (const { room, clips: roomClips } of grouped.values()) {
    const existingMembers = (
      await prisma.roomUserChat.findMany({
        where: { chummeSubCategoryId: room.id, userId: { in: personaAccounts } },
        select: { userId: true },
        orderBy: { userId: "asc" },
      })
    ).map((m) => m.userId);
    const pool = existingMembers.length ? existingMembers : personaAccounts;

    roomClips.forEach((clip, i) => {
      const authorId = pool[seedFrom(`${room.key}:${clip.fileId}`) % pool.length];
      if (!existingMembers.includes(authorId)) {
        memberships.push({
          id: uuidV5(`blackpink-broome:member:${room.key}:voice:${authorId}`, NAMESPACE),
          userId: authorId,
          chummeSubCategoryId: room.id,
          userChatRole: "MEMBER",
          joinedAt: new Date(now - 3 * 24 * 60 * 60 * 1000),
        });
      }
      messages.push({
        id: voiceMessageId(room.key, clip.fileId),
        chummeSubCategoryId: room.id,
        authorId,
        // The client keys off voiceMessage and never renders content alongside.
        content: Prisma.DbNull,
        voiceMessageId: clip.fileId,
        // Spread across the last few hours, newest last, so they read as recent.
        createdAt: new Date(now - (roomClips.length - i) * 47 * 60 * 1000),
      });
    });
    byRoom[room.name] = roomClips.length;
  }

  if (memberships.length) {
    await prisma.roomUserChat.createMany({ data: memberships, skipDuplicates: true });
  }
  const inserted = await prisma.roomMessage.createMany({
    data: messages,
    skipDuplicates: true,
  });
  const unlabeled = clips.filter((c) => !c.synthetic).length;
  console.log(
    `🎤 Voice notes: +${inserted.count} (of ${messages.length}) — ` +
      Object.entries(byRoom).map(([n, c]) => `${n} ${c}`).join(", ") +
      (unlabeled ? ` · ${unlabeled} clip(s) without an AI-generated label` : ""),
  );
  return { added: inserted.count, total: messages.length, byRoom };
}

async function seedBlackpinkChat(
  prisma: PrismaClient,
  chat: ReturnType<typeof planBlackpinkChat>,
) {
  // Creates any missing persona accounts; existing ones are returned as-is.
  const personas = await ensurePersonas(prisma);

  // ensurePersonas matches on email OR username, so a real account that
  // happens to hold a persona's username would come back here. Only accept
  // accounts on the unroutable persona domain; never post as a real user.
  const accounts = await prisma.user.findMany({
    where: { id: { in: personas.map((p) => p.id) } },
    select: { id: true, username: true, email: true },
  });
  const idByUsername = new Map<string, string>();
  for (const account of accounts) {
    if (account.email.endsWith(PERSONA_EMAIL_DOMAIN)) {
      idByUsername.set(account.username, account.id);
    }
  }
  const userId = (username: string) => {
    const id = idByUsername.get(username);
    if (!id) {
      throw new Error(
        `Chat author "${username}" has no ${PERSONA_EMAIL_DOMAIN} persona account ` +
          "(missing, or the username belongs to a real user). Refusing to post as them.",
      );
    }
    return id;
  };
  // Resolve everyone up front so a bad author fails before any chat row.
  for (const room of chat.rooms) room.members.forEach(userId);

  const now = Date.now();
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60 * 1000);

  // Memberships: MEMBER, joined a day before the room's oldest line. The
  // (userId, chummeSubCategoryId) unique makes skipDuplicates an upsert that
  // never changes an existing row's role.
  const memberships = chat.rooms.flatMap((room) =>
    room.members.map((username) => ({
      id: uuidV5(`blackpink-broome:member:${room.key}:${username}`, NAMESPACE),
      userId: userId(username),
      chummeSubCategoryId: room.id,
      userChatRole: "MEMBER" as const,
      joinedAt: at(room.oldestMinutesAgo + 24 * 60),
    })),
  );
  const insertedMembers = await prisma.roomUserChat.createMany({
    data: memberships,
    skipDuplicates: true,
  });
  console.log(
    `✅ Chat memberships: +${insertedMembers.count} (of ${memberships.length})`,
  );

  // Messages, shallowest first: a reply's parentMessageId FK needs the parent
  // committed. Ids are UUIDv5s, so skipDuplicates makes re-runs no-ops.
  const maxDepth = Math.max(0, ...chat.messages.map((m) => m.depth));
  let insertedMessages = 0;
  for (let depth = 0; depth <= maxDepth; depth++) {
    const layer = chat.messages.filter((m) => m.depth === depth);
    if (layer.length === 0) continue;
    const res = await prisma.roomMessage.createMany({
      data: layer.map((m) => ({
        id: m.id,
        chummeSubCategoryId: m.roomId,
        authorId: userId(m.author),
        content: m.content,
        createdAt: at(m.minutesAgo),
        ...(m.parentId ? { parentMessageId: m.parentId } : {}),
      })),
      skipDuplicates: true,
    });
    insertedMessages += res.count;
  }
  console.log(
    `✅ Chat messages: +${insertedMessages} (of ${chat.messages.length})`,
  );

  const reactions = chat.messages.flatMap((m) =>
    m.reactions.map((r, k) => ({
      id: uuidV5(
        `blackpink-broome:react:${m.roomKey}:${m.key}:${r.author}:${r.emoji}`,
        NAMESPACE,
      ),
      messageId: m.id,
      userId: userId(r.author),
      emoji: r.emoji,
      createdAt: new Date(
        Math.min(now, at(m.minutesAgo).getTime() + (k + 1) * 60 * 1000),
      ),
    })),
  );
  const insertedReactions = await prisma.roomMessageReaction.createMany({
    data: reactions,
    skipDuplicates: true,
  });
  console.log(
    `✅ Chat reactions: +${insertedReactions.count} (of ${reactions.length})`,
  );
}

/**
 * Inserting RoomUserChat rows directly skips `RoomUserChatRepo.join`, which is
 * what normally bumps `populationCount` (the "N members" label and the globe's
 * heat). Raise each room to its member rows and the community to its distinct
 * members across rooms. Only ever raises, like roomChat.seeder, so a higher
 * value on an adopted community survives.
 */
async function raisePopulationCounts(
  prisma: PrismaClient,
  roomIds: string[],
  categoryId: string,
) {
  const perRoom = await prisma.roomUserChat.groupBy({
    by: ["chummeSubCategoryId"],
    where: { chummeSubCategoryId: { in: roomIds } },
    _count: { _all: true },
  });
  for (const row of perRoom) {
    await prisma.chummeSubCategory.updateMany({
      where: {
        id: row.chummeSubCategoryId,
        populationCount: { lt: row._count._all },
      },
      data: { populationCount: row._count._all },
    });
  }

  const allRoomIds = (
    await prisma.chummeSubCategory.findMany({
      where: { chummeCategoryId: categoryId },
      select: { id: true },
    })
  ).map((r) => r.id);
  const distinct = (
    await prisma.roomUserChat.groupBy({
      by: ["userId"],
      where: { chummeSubCategoryId: { in: allRoomIds } },
    })
  ).length;
  await prisma.chummeCategory.updateMany({
    where: { id: categoryId, populationCount: { lt: distinct } },
    data: { populationCount: distinct },
  });
  console.log(
    `📊 Population: community ≥ ${distinct} distinct members; rooms ${perRoom.map((r) => r._count._all).join("/")}`,
  );
}

/**
 * Remove what this seeder wrote, and nothing else.
 *
 * Safety rule: the purge never selects rows by "everything in these rooms".
 * It only deletes rows it can name from code:
 *  - RoomMessages whose ids are the seeder's own UUIDv5s (curated links +
 *    BLACKPINK_CHAT lines), leaves first. A seeded message that someone else
 *    replied to is kept, with its parents.
 *  - Reactions on exactly those messages being deleted (any reactor: the
 *    message is going, and the FK would block it otherwise).
 *  - RoomUserChat rows in the seeder's rooms for the system user and the
 *    `@chumme.local` personas named in BLACKPINK_CHAT only.
 *  - A room only if its id is one of the seeder's deterministic room ids AND it
 *    is now empty (no messages, members, clip discussions, topics, ingestion
 *    targets or sport leagues). Otherwise it is kept with a warning.
 *  - The community only if its id is the seeder's own category id (an adopted
 *    community is never deleted), it has no rooms left at all, and nothing
 *    else hangs off it (invites, access grants, join requests, events, clip
 *    discussions, ingestion targets). The design only alongside it.
 * Crawled SocialFeedItems routed to a room/community being deleted are kept,
 * just unassigned. Shared rows (artist, album, personas, files, users) stay.
 */
export async function purgeBlackpinkBroome(prisma: PrismaClient) {
  console.log(
    `🗑️  Purging "${BLACKPINK_COMMUNITY_NAME}" rows this seeder wrote...`,
  );
  const plan = planBlackpinkBroome();
  const roomIds = plan.rooms.map((r) => r.id);
  const warnings: string[] = [];

  // 1. Seeded messages, leaves first (replies before parents). A message with
  // any remaining reply — e.g. a real user's — never becomes a leaf, so it and
  // its ancestors are kept.
  const messageIds = seededMessageIds(plan);

  // Voice notes: their ids derive from (room, file), and the file ids live in
  // the database, so match candidates against the derived id rather than
  // deleting "every voice note in these rooms".
  const roomKeyById = new Map(plan.rooms.map((r) => [r.id, r.key]));
  const voiceCandidates = await prisma.roomMessage.findMany({
    where: { chummeSubCategoryId: { in: roomIds }, voiceMessageId: { not: null } },
    select: { id: true, chummeSubCategoryId: true, voiceMessageId: true },
  });
  for (const m of voiceCandidates) {
    const key = roomKeyById.get(m.chummeSubCategoryId);
    if (key && m.id === voiceMessageId(key, m.voiceMessageId!)) messageIds.push(m.id);
  }

  let removedMessages = 0;
  let removedReactions = 0;
  for (;;) {
    const leaves = (
      await prisma.roomMessage.findMany({
        where: { id: { in: messageIds }, replies: { none: {} } },
        select: { id: true },
      })
    ).map((m) => m.id);
    if (leaves.length === 0) break;
    const r = await prisma.roomMessageReaction.deleteMany({
      where: { messageId: { in: leaves } },
    });
    const m = await prisma.roomMessage.deleteMany({
      where: { id: { in: leaves }, replies: { none: {} } },
    });
    removedReactions += r.count;
    removedMessages += m.count;
    if (m.count === 0) break;
  }
  const keptMessages = await prisma.roomMessage.count({
    where: { id: { in: messageIds } },
  });
  if (keptMessages > 0) {
    warnings.push(
      `${keptMessages} seeded message(s) kept: other users replied to them`,
    );
  }

  // 2. Memberships the seeder created: system user + chat personas only.
  const systemUser = await findSystemUser(prisma);
  const personaUsers = await prisma.user.findMany({
    where: {
      username: { in: chatUsernames() },
      email: { endsWith: PERSONA_EMAIL_DOMAIN },
    },
    select: { id: true },
  });
  const memberUserIds = [
    ...(systemUser ? [systemUser.id] : []),
    ...personaUsers.map((u) => u.id),
  ];
  const members = await prisma.roomUserChat.deleteMany({
    where: {
      chummeSubCategoryId: { in: roomIds },
      userId: { in: memberUserIds },
    },
  });

  // Personas joined only to post a voice note, identified by their derived id.
  const voiceMemberIds = (
    await prisma.roomUserChat.findMany({
      where: {
        chummeSubCategoryId: { in: roomIds },
        user: { email: { endsWith: PERSONA_EMAIL_DOMAIN } },
      },
      select: { id: true, userId: true, chummeSubCategoryId: true },
    })
  )
    .filter((row) => {
      const key = roomKeyById.get(row.chummeSubCategoryId);
      return (
        key &&
        row.id === uuidV5(`blackpink-broome:member:${key}:voice:${row.userId}`, NAMESPACE)
      );
    })
    .map((row) => row.id);
  if (voiceMemberIds.length) {
    const vm = await prisma.roomUserChat.deleteMany({ where: { id: { in: voiceMemberIds } } });
    members.count += vm.count;
  }

  // 3. Rooms: only the seeder's ids, and only once nothing else is in them.
  const rooms = await prisma.chummeSubCategory.findMany({
    where: { id: { in: roomIds } },
    select: {
      id: true,
      name: true,
      _count: {
        select: {
          roomMessages: true,
          userChatRooms: true,
          discussions: true,
          chummeTopicCategories: true,
          ingestionTargets: true,
          sportLeagues: true,
        },
      },
    },
  });
  const deletableRooms: string[] = [];
  for (const room of rooms) {
    const blockers = Object.entries(room._count).filter(([, n]) => n > 0);
    if (blockers.length > 0) {
      warnings.push(
        `room "${room.name}" (${room.id}) kept: still has ${blockers.map(([k, n]) => `${n} ${k}`).join(", ")}`,
      );
    } else {
      deletableRooms.push(room.id);
    }
  }
  // Crawled posts that were routed here keep existing, just unassigned.
  await prisma.socialFeedItem.updateMany({
    where: { chummeSubCategoryId: { in: deletableRooms } },
    data: { chummeSubCategoryId: null },
  });
  const sc = await prisma.chummeSubCategory.deleteMany({
    where: { id: { in: deletableRooms } },
  });

  // 4. Community + design: only the seeder's own ids, only when bare.
  const cats = await prisma.chummeCategory.findMany({
    where: {
      OR: [
        { id: plan.categoryId },
        { note: { startsWith: BLACKPINK_BROOME_MARKER } },
      ],
    },
    select: {
      id: true,
      name: true,
      chummeVisualDesignId: true,
      _count: {
        select: {
          chummeSubCategories: true,
          accessGrants: true,
          invites: true,
          joinRequests: true,
          discussions: true,
          communityEvents: true,
          ingestionTargets: true,
        },
      },
    },
  });
  let removedCategories = 0;
  let removedDesigns = 0;
  for (const cat of cats) {
    if (cat.id !== plan.categoryId) {
      warnings.push(
        `community "${cat.name}" (${cat.id}) kept: adopted with --adopt, not created by this seeder`,
      );
      continue;
    }
    const blockers = Object.entries(cat._count).filter(([, n]) => n > 0);
    if (blockers.length > 0) {
      warnings.push(
        `community "${cat.name}" (${cat.id}) kept: still has ${blockers.map(([k, n]) => `${n} ${k}`).join(", ")}`,
      );
      continue;
    }
    await prisma.socialFeedItem.updateMany({
      where: { chummeCategoryId: cat.id },
      data: { chummeCategoryId: null },
    });
    await prisma.chummeCategory.delete({ where: { id: cat.id } });
    removedCategories += 1;
    if (cat.chummeVisualDesignId === plan.designId) {
      const dd = await prisma.chummeCategoryDesign.deleteMany({
        where: {
          id: plan.designId,
          chummeCategory: { is: null },
          chummeSubCategory: { is: null },
          chummeTopicCategory: { is: null },
        },
      });
      removedDesigns += dd.count;
    }
  }

  for (const w of warnings) console.warn(`⚠️  ${w}`);
  console.log(
    `✅ Removed ${removedCategories} community, ${removedDesigns} design, ${sc.count}/${plan.rooms.length} rooms, ` +
      `${removedMessages} messages, ${removedReactions} reactions, ${members.count} memberships.`,
  );
}
