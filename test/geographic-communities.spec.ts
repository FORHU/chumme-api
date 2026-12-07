import { strict as assert } from "assert";
import { PrismaClient } from "@prisma/client";
import {
  GEOGRAPHIC_TOPICS,
  geographicCommunityAt,
  geographicId,
  GeographicPlace,
  planGeographicCommunities,
  writeGeographicBatch,
} from "../prisma/seeders/geographicCommunities.seeder";
import {
  categoryBrowseFilters,
  parseCategoryBounds,
} from "../src/utils/category-browse.util";
import ChummeCategoryRepo from "../src/repositories/chumme-category.repository";
import { prisma } from "../src/utils/prisma";

const places: GeographicPlace[] = [
  {
    id: "1",
    name: "San Jose",
    country: "PH",
    region: "Central Luzon",
    area: "Bulacan",
    latitude: 14.81,
    longitude: 121.04,
  },
  {
    id: "2",
    name: "Buboy",
    country: "PH",
    region: "Calabarzon",
    area: "Nagcarlan",
    latitude: 14.13,
    longitude: 121.43,
  },
  {
    id: "3",
    name: "Tokyo",
    country: "JP",
    region: "Tokyo",
    area: "",
    latitude: 35.68,
    longitude: 139.69,
  },
  {
    id: "4",
    name: "Berlin",
    country: "DE",
    region: "Berlin",
    area: "",
    latitude: 52.52,
    longitude: 13.4,
  },
];

describe("large geographic community seeding", () => {
  it("allocates the requested total and visits every locality before adding more topics", () => {
    const plan = planGeographicCommunities(places, 20, 0.35);
    assert.equal(plan.philippinesCount, 7);
    assert.equal(plan.worldCount, 13);
    const records = Array.from({ length: plan.total }, (_, index) =>
      geographicCommunityAt(plan, index, "owner"),
    );
    assert.equal(new Set(records.map((record) => record.category.id)).size, 20);
    assert.equal(
      new Set(records.map((record) => record.place.id)).size,
      places.length,
    );
    assert.equal(records[0].topic, "Neighbors");
    assert.equal(records[1].topic, "Neighbors");
    assert.equal(records[plan.philippinesCount].topic, "Neighbors");
  });

  it("uses real coordinates and zero participation, without automatic content discovery", () => {
    const record = geographicCommunityAt(
      planGeographicCommunities(places, 20),
      1,
      "owner",
    );
    assert.deepEqual(record.design.position, { x: 121.43, y: 14.13 });
    assert.equal(record.category.populationCount, 0);
    assert.equal(record.room.populationCount, 0);
    assert.equal(record.category.ownerId, "owner");
    assert.equal(record.room.chummeCategoryId, record.category.id);
    assert.equal(record.design.discoveryEnabled, false);
    assert.equal(record.design.aiChatEnabled, false);
    assert.deepEqual(record.category.discoveryKeywords, []);
    assert.match(record.category.note!, /starter community/i);
    assert.match(record.category.name, /Buboy, Nagcarlan, PH/);
  });

  it("handles Philippines-only/world-only inputs and keeps at least one community per place", () => {
    const philippinesOnly = planGeographicCommunities(places.slice(0, 2), 10);
    assert.equal(philippinesOnly.philippinesCount, 10);
    assert.equal(philippinesOnly.worldCount, 0);
    const worldOnly = planGeographicCommunities(places.slice(2), 10);
    assert.equal(worldOnly.philippinesCount, 0);
    assert.equal(worldOnly.worldCount, 10);
    assert.equal(
      planGeographicCommunities(places, places.length, 1).worldCount,
      2,
    );
    assert.equal(
      planGeographicCommunities(places, places.length, 0).philippinesCount,
      2,
    );
  });

  it("refuses impossible totals, invalid shares and invalid indexes", () => {
    assert.throws(
      () =>
        planGeographicCommunities(
          places,
          places.length * GEOGRAPHIC_TOPICS.length + 1,
        ),
      /exceeds/,
    );
    for (const total of [0, -1, 1.5, NaN, Infinity])
      assert.throws(() => planGeographicCommunities(places, total));
    for (const share of [-1, 2, NaN])
      assert.throws(() => planGeographicCommunities(places, 10, share));
    assert.throws(() =>
      geographicCommunityAt(planGeographicCommunities(places, 10), 10, "owner"),
    );
    assert.throws(() =>
      geographicCommunityAt(planGeographicCommunities(places, 10), -1, "owner"),
    );
  });

  it("preserves the topic when a locality name needs shortening", () => {
    const longPlace = { ...places[0], name: "Long locality name ".repeat(20) };
    const record = geographicCommunityAt(
      planGeographicCommunities([longPlace], 1),
      0,
      "owner",
    );
    assert(record.category.name.length <= 100);
    assert(record.category.name.endsWith(" · Neighbors"));
  });

  it("replays a committed batch with the same IDs and writes all three relations atomically", async () => {
    const calls: any[] = [];
    let transactions = 0;
    const createMany = (model: string) => (args: any) => {
      calls.push({ model, ...args });
      return { count: args.data.length };
    };
    const prisma = {
      chummeCategoryDesign: { createMany: createMany("design") },
      chummeCategory: { createMany: createMany("category") },
      chummeSubCategory: { createMany: createMany("room") },
      $transaction: async (queries: unknown[]) => {
        transactions++;
        return queries;
      },
    } as unknown as PrismaClient;
    const plan = planGeographicCommunities(places, 20);
    const first = await writeGeographicBatch(prisma, plan, "owner", 0, 3);
    await writeGeographicBatch(prisma, plan, "owner", 0, 3);
    assert.deepEqual(first, { designs: 3, communities: 3, rooms: 3 });
    assert.equal(transactions, 2);
    assert.deepEqual(calls.slice(0, 3), calls.slice(3));
    assert(calls.every((call) => call.skipDuplicates));
    assert.equal(calls[1].data[0].chummeVisualDesignId, calls[0].data[0].id);
    assert.equal(calls[2].data[0].chummeCategoryId, calls[1].data[0].id);
    assert.notEqual(geographicId("circle:1:0"), geographicId("room:1:0"));
  });
});

describe("bounded geographic category discovery", () => {
  it("caps list reads, uses a stable cursor and keeps visibility restrictions alongside geography", async () => {
    const original = prisma.chummeCategory.findMany;
    let query: any;
    (prisma.chummeCategory as any).findMany = async (options: unknown) => {
      query = options;
      return [];
    };
    try {
      await ChummeCategoryRepo.getAllCategories({
        userId: "viewer",
        country: "PH",
        limit: 1000000,
        after: "last-circle",
      });
      assert.equal(query.take, 2000);
      assert.deepEqual(query.cursor, { id: "last-circle" });
      assert.equal(query.skip, 1);
      assert.deepEqual(query.orderBy, [
        { isStarter: "asc" },
        { createdAt: "desc" },
        { id: "asc" },
      ]);
      assert.equal(query.where.deletedAt, null);
      assert.deepEqual(query.where.AND[1], { targetCountries: { has: "PH" } });
      assert.match(JSON.stringify(query.where.AND[0]), /PERSONAL/);
      assert.match(JSON.stringify(query.where.AND[0]), /viewer/);
      await ChummeCategoryRepo.getAllCategories();
      assert.equal(query.take, 1000);
    } finally {
      prisma.chummeCategory.findMany = original;
    }
  });

  it("keeps starters out of the whole-globe overview but in narrowed browsing", async () => {
    const original = prisma.chummeCategory.findMany;
    let query: any;
    (prisma.chummeCategory as any).findMany = async (options: unknown) => {
      query = options;
      return [];
    };
    const excludesStarters = () =>
      query.where.AND.some((filter: any) => filter.isStarter === false);
    try {
      await ChummeCategoryRepo.getAllCategories({ userId: "viewer" });
      assert(excludesStarters());
      await ChummeCategoryRepo.getAllCategories({ country: "PH" });
      assert(!excludesStarters());
      await ChummeCategoryRepo.getAllCategories({ search: "Manila" });
      assert(!excludesStarters());
    } finally {
      prisma.chummeCategory.findMany = original;
    }
  });

  it("fills a map window with real Circles first, then starters found by design position", async () => {
    const original = prisma.chummeCategory.findMany;
    const originalTransaction = prisma.$transaction;
    const queries: any[] = [];
    let designLimit: unknown;
    (prisma.chummeCategory as any).findMany = async (options: any) => {
      queries.push(options);
      return queries.length === 1
        ? [{ id: "real" }]
        : options.where.AND.at(-1).chummeVisualDesignId.in.map(
            (id: string) => ({ id: `circle-${id}` }),
          );
    };
    (prisma as any).$transaction = async (run: any) =>
      run({
        $executeRaw: async () => 0,
        $queryRaw: async (_sql: unknown, ...values: unknown[]) => {
          designLimit = values.at(-1);
          return [{ id: "d1" }, { id: "d2" }];
        },
      });
    try {
      const circles = await ChummeCategoryRepo.getAllCategories({
        limit: 3,
        bounds: [116, 4, 127, 21],
      });
      assert.deepEqual(
        circles.map((circle) => circle.id),
        ["real", "circle-d1", "circle-d2"],
      );
      const [real, starters] = queries;
      assert(real.where.AND.some((f: any) => f.isStarter === false));
      assert.match(JSON.stringify(real.where.AND), /chummeVisualDesign/);
      assert(starters.where.AND.some((f: any) => f.isStarter === true));
      assert.equal(starters.take, 2);
      assert.equal(designLimit, 4);
    } finally {
      prisma.chummeCategory.findMany = original;
      prisma.$transaction = originalTransaction;
    }
  });

  it("accepts Philippine windows and windows across the international date line", () => {
    assert.deepEqual(parseCategoryBounds("116,4,127,22"), [116, 4, 127, 22]);
    const filters = categoryBrowseFilters({
      country: "PH",
      search: "Nagcarlan",
      bounds: [170, -20, -170, 20],
    });
    assert.deepEqual(filters[0], { targetCountries: { has: "PH" } });
    assert.deepEqual(filters[1], {
      name: { contains: "Nagcarlan", mode: "insensitive" },
    });
    assert.match(JSON.stringify(filters[2]), /"OR"/);
  });

  it("rejects invalid/inverted latitude bounds and preserves zero coordinates", () => {
    for (const bounds of [
      "",
      "1,2,3",
      "1,,3,4",
      "a,2,3,4",
      "181,0,1,2",
      "0,-91,1,2",
      "0,5,1,4",
    ])
      assert.throws(() => parseCategoryBounds(bounds), /bounds/);
    assert.deepEqual(parseCategoryBounds("0,0,0,0"), [0, 0, 0, 0]);
    assert.deepEqual(categoryBrowseFilters({}), []);
  });
});
