import { PrismaClient } from "@prisma/client";
import fs from "fs";
import path from "path";
import { ARTISTS_DATA } from "./chummeArtists.seeder";
import { ALBUMS_DATA } from "./musicAlbums.seeder";
import { PERSONA_DATA, PERSONA_FILE_DATA } from "./chummeArtistPersona.seeder";
import {
  classify,
  DISABLED_PLATFORMS,
  type LinkPlatform,
} from "./roomLinks.seeder";
import { uuidV5 } from "./roomChat.seeder";

/**
 * One hand-placed community: "Black Pink", pinned on Broome, Western Australia,
 * carrying only the BLACKPINK items the other seeders already define.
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
 * Every row this creates carries BLACKPINK_BROOME_MARKER in its note, ids are
 * UUIDv5s, and `purgeBlackpinkBroome` removes exactly those rows. Shared rows
 * (artist, album, personas, files) are upserted with the same values their
 * own seeders write, and are never deleted by the purge.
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

export type BlackpinkBroomeOptions = {
  /** Take over an existing "Black Pink" community this seeder did not create. */
  adopt?: boolean;
  /** Post the curated BLACKPINK links into the lounge as the system user. */
  withLinks?: boolean;
};

export async function seedBlackpinkBroome(
  prisma: PrismaClient,
  options: BlackpinkBroomeOptions = {},
) {
  console.log(
    `🖤💗 Seeding "${BLACKPINK_COMMUNITY_NAME}" at ${BROOME.city}, ${BROOME.region}...`,
  );
  const plan = planBlackpinkBroome();

  if (plan.artists.length === 0) {
    throw new Error(
      "No BLACKPINK artist in chummeArtists.seeder — nothing to attach.",
    );
  }

  const systemUser =
    (await prisma.user.findFirst({ where: { email: "aiforhu@gmail.com" } })) ??
    (await prisma.user.findFirst({ orderBy: { createdAt: "asc" } }));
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
        id: uuidV5(`blackpink-broome:link:${link.url}`, NAMESPACE),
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

  console.log(
    `🎉 "${BLACKPINK_COMMUNITY_NAME}" pinned at [${BROOME.lng}, ${BROOME.lat}] with ${plan.rooms.length} rooms.`,
  );
}

/**
 * Remove the community, its design and rooms (and anything posted in them).
 * Shared rows — artist, album, personas, files — are left alone.
 */
export async function purgeBlackpinkBroome(prisma: PrismaClient) {
  console.log(`🗑️  Purging rows marked ${BLACKPINK_BROOME_MARKER}...`);

  const cats = await prisma.chummeCategory.findMany({
    where: { note: { startsWith: BLACKPINK_BROOME_MARKER } },
    select: { id: true, chummeVisualDesignId: true },
  });
  if (cats.length === 0) {
    console.log("Nothing to purge.");
    return;
  }
  const categoryIds = cats.map((c) => c.id);
  const designIds = cats
    .map((c) => c.chummeVisualDesignId)
    .filter((id): id is string => Boolean(id));

  const subIds = (
    await prisma.chummeSubCategory.findMany({
      where: { chummeCategoryId: { in: categoryIds } },
      select: { id: true },
    })
  ).map((s) => s.id);

  const messageIds = (
    await prisma.roomMessage.findMany({
      where: { chummeSubCategoryId: { in: subIds } },
      select: { id: true },
    })
  ).map((m) => m.id);

  await prisma.roomMessageReaction.deleteMany({
    where: { messageId: { in: messageIds } },
  });
  await prisma.roomMessage.deleteMany({
    where: {
      chummeSubCategoryId: { in: subIds },
      parentMessageId: { not: null },
    },
  });
  const msgs = await prisma.roomMessage.deleteMany({
    where: { chummeSubCategoryId: { in: subIds } },
  });
  await prisma.roomUserChat.deleteMany({
    where: { chummeSubCategoryId: { in: subIds } },
  });
  // Crawled posts that were routed here keep existing, just unassigned.
  await prisma.socialFeedItem.updateMany({
    where: { chummeSubCategoryId: { in: subIds } },
    data: { chummeSubCategoryId: null },
  });
  await prisma.socialFeedItem.updateMany({
    where: { chummeCategoryId: { in: categoryIds } },
    data: { chummeCategoryId: null },
  });
  const sc = await prisma.chummeSubCategory.deleteMany({
    where: { id: { in: subIds } },
  });
  const cc = await prisma.chummeCategory.deleteMany({
    where: { id: { in: categoryIds } },
  });
  const dd = await prisma.chummeCategoryDesign.deleteMany({
    where: { id: { in: designIds } },
  });

  console.log(
    `✅ Removed ${cc.count} community, ${sc.count} rooms, ${dd.count} designs, ${msgs.count} messages.`,
  );
}
