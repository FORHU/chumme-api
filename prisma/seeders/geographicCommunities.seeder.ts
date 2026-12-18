import crypto from "crypto";
import fs from "fs";
import readline from "readline";
import { PrismaClient, Prisma } from "@prisma/client";

export const GEOGRAPHIC_MARKER = "[seeded:geography:v1]";
export const GEOGRAPHIC_TOPICS = [
  ["Neighbors", "Community", "🏘️"],
  ["Local Help", "Community", "🤝"],
  ["Food and Cooking", "Food", "🍲"],
  ["Music", "Music", "🎵"],
  ["Sports Fans", "Sports", "⚽"],
  ["Local Events", "Community", "📅"],
  ["Language Exchange", "Languages", "🗣️"],
  ["Karaoke", "Karaoke", "🎤"],
  ["Gaming", "Gaming", "🎮"],
  ["Students", "Learning", "📚"],
  ["Parents", "Community", "👨‍👩‍👧"],
  ["Small Business", "Business", "🏪"],
  ["Travel and Local Tips", "Travel", "🧭"],
  ["Arts and Crafts", "Arts", "🎨"],
  ["Pets", "Community", "🐾"],
  ["Gardening", "Community", "🌱"],
  ["Walking and Fitness", "Sports", "👟"],
  ["Cycling", "Sports", "🚲"],
  ["Basketball", "Sports", "🏀"],
  ["Dance", "Arts", "💃"],
  ["Photography", "Arts", "📷"],
  ["Books", "Learning", "📖"],
  ["Movies and TV", "Entertainment", "🎬"],
  ["Technology", "Learning", "💻"],
  ["Career Conversations", "Business", "💼"],
  ["Community Volunteering", "Community", "🙌"],
  ["Local History", "Learning", "🏛️"],
  ["Commuters", "Community", "🚌"],
  ["Local Creators", "Arts", "🎙️"],
  ["Home Projects", "Community", "🛠️"],
  ["Weekend Adventures", "Travel", "🏕️"],
  ["Daily Questions", "Community", "💬"],
] as const;

export interface GeographicPlace {
  id: string;
  name: string;
  asciiName?: string;
  country: string;
  region: string;
  area: string;
  latitude: number;
  longitude: number;
}

export interface GeographicPlan {
  philippines: GeographicPlace[];
  world: GeographicPlace[];
  philippinesCount: number;
  worldCount: number;
  total: number;
}

export function geographicId(key: string): string {
  const bytes = crypto
    .createHash("sha256")
    .update(`chumme:geography:v1:${key}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function loadGeographicPlaces(
  filename: string,
): Promise<GeographicPlace[]> {
  const input = fs.createReadStream(filename, { encoding: "utf8" });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const places: GeographicPlace[] = [];
  const seen = new Set<string>();
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      const place: GeographicPlace = JSON.parse(line);
      if (
        !/^\d+$/.test(place.id) ||
        !place.name?.trim() ||
        !/^[A-Z]{2}$/.test(place.country) ||
        !Number.isFinite(place.latitude) ||
        Math.abs(place.latitude) > 90 ||
        !Number.isFinite(place.longitude) ||
        Math.abs(place.longitude) > 180 ||
        seen.has(place.id)
      ) {
        throw new Error(
          `Invalid or duplicate geographic place at input line ${places.length + 1}`,
        );
      }
      seen.add(place.id);
      places.push(place);
    }
  } finally {
    lines.close();
    input.destroy();
  }
  // Disperse the country/locality order, keeping it repeatable for checkpoints.
  const order = new Map(
    places.map((place) => [place.id, geographicId(place.id)]),
  );
  places.sort((a, b) => order.get(a.id)!.localeCompare(order.get(b.id)!));
  return places;
}

export function planGeographicCommunities(
  places: GeographicPlace[],
  total: number,
  philippinesShare = 0.35,
): GeographicPlan {
  if (!Number.isSafeInteger(total) || total < 1)
    throw new Error("Total must be a positive safe integer");
  if (
    !Number.isFinite(philippinesShare) ||
    philippinesShare < 0 ||
    philippinesShare > 1
  ) {
    throw new Error("Philippines share must be between 0 and 1");
  }
  const philippines = places.filter((place) => place.country === "PH");
  const world = places.filter((place) => place.country !== "PH");
  const phCapacity = philippines.length * GEOGRAPHIC_TOPICS.length;
  const worldCapacity = world.length * GEOGRAPHIC_TOPICS.length;
  if (total > phCapacity + worldCapacity)
    throw new Error(
      `Requested total exceeds the ${phCapacity + worldCapacity} unique place/topic combinations`,
    );
  // Ensure each source locality gets at least one Circle when the total permits.
  const phFloor = total >= places.length ? philippines.length : 0;
  const worldFloor = total >= places.length ? world.length : 0;
  const philippinesCount = Math.max(
    phFloor,
    total - worldCapacity,
    Math.min(
      Math.round(total * philippinesShare),
      phCapacity,
      total - worldFloor,
    ),
  );
  return {
    philippines,
    world,
    philippinesCount,
    worldCount: total - philippinesCount,
    total,
  };
}

export function geographicCommunityAt(
  plan: GeographicPlan,
  index: number,
  ownerId: string,
) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= plan.total)
    throw new Error("Community index is out of range");
  const isPhilippines = index < plan.philippinesCount;
  const group = isPhilippines ? plan.philippines : plan.world;
  const offset = isPhilippines ? index : index - plan.philippinesCount;
  const place = group[offset % group.length];
  const topicIndex = Math.floor(offset / group.length);
  const [topic, tag, emojiIcon] = GEOGRAPHIC_TOPICS[topicIndex];
  const key = `${place.id}:${topicIndex}`;
  const categoryId = geographicId(`circle:${key}`);
  const designId = geographicId(`design:${key}`);
  const area = place.area || place.region;
  const location = [
    place.name,
    area && area !== place.name ? area : "",
    place.country,
  ]
    .filter(Boolean)
    .join(", ");
  const topicSuffix = ` · ${topic}`;
  const name = `${location.slice(0, 100 - topicSuffix.length)}${topicSuffix}`;
  const description = `Chumme starter community for ${location}. Talk about ${topic.toLowerCase()} and meet people nearby. Newly created; participation starts with you.`;
  const colors = [
    "#8B5CF6",
    "#0F766E",
    "#C2410C",
    "#BE185D",
    "#1D4ED8",
    "#4D7C0F",
  ];
  const primary = colors[Number(place.id) % colors.length];
  const design: Prisma.ChummeCategoryDesignCreateManyInput = {
    id: designId,
    name: `${name} Design`,
    position: { x: place.longitude, y: place.latitude },
    colorSet: { primary, secondary: primary, border: primary },
    sizeSet: { radius: 4, maxRadius: 90 },
    tags: [tag, "Local", place.country],
    emojiIcon,
    capacity: 1000,
    status: "active",
    aiChatEnabled: false,
    discoveryEnabled: false,
    metaData: {
      seeded: true,
      kind: "starter-community",
      source: "geonames",
      geonameId: place.id,
      country: place.country,
      region: place.region,
      area: place.area,
      topic,
      description,
      attribution: "GeoNames, CC BY 4.0",
      sourceUrl: `https://www.geonames.org/${place.id}/`,
    },
  };
  const category: Prisma.ChummeCategoryCreateManyInput = {
    id: categoryId,
    name,
    note: `${GEOGRAPHIC_MARKER} ${description}`,
    ownerId,
    visibility: "PUBLIC",
    chummeTraits: "COMMUNITIES",
    populationCount: 0,
    targetCountries: [place.country],
    discoveryKeywords: [],
    channelId: [],
    chummeVisualDesignId: designId,
    isStarter: true,
  };
  const room: Prisma.ChummeSubCategoryCreateManyInput = {
    id: geographicId(`room:${key}`),
    name: "Conversation",
    note: `${GEOGRAPHIC_MARKER} ${description}`,
    ownerId,
    chummeCategoryId: categoryId,
    chummeTraits: "COMMUNITIES",
    populationCount: 0,
    targetCountries: [place.country],
    discoveryKeywords: [],
    channelId: [],
  };
  return { place, topic, design, category, room };
}

export async function writeGeographicBatch(
  prisma: PrismaClient,
  plan: GeographicPlan,
  ownerId: string,
  start: number,
  end: number,
) {
  const records = Array.from({ length: end - start }, (_, offset) =>
    geographicCommunityAt(plan, start + offset, ownerId),
  );
  // A committed batch always contains designs, Circles and usable chat rooms.
  // Stable IDs and skipDuplicates make replay after a crash safe.
  const result = await prisma.$transaction([
    prisma.chummeCategoryDesign.createMany({
      data: records.map((record) => record.design),
      skipDuplicates: true,
    }),
    prisma.chummeCategory.createMany({
      data: records.map((record) => record.category),
      skipDuplicates: true,
    }),
    prisma.chummeSubCategory.createMany({
      data: records.map((record) => record.room),
      skipDuplicates: true,
    }),
  ]);
  return {
    designs: result[0].count,
    communities: result[1].count,
    rooms: result[2].count,
  };
}
