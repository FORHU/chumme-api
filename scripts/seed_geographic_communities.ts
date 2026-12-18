import "dotenv/config";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { PrismaClient } from "@prisma/client";
import {
  GEOGRAPHIC_MARKER,
  GEOGRAPHIC_TOPICS,
  geographicCommunityAt,
  loadGeographicPlaces,
  planGeographicCommunities,
  writeGeographicBatch,
} from "../prisma/seeders/geographicCommunities.seeder";

function argument(name: string, fallback: string) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--"))
    throw new Error(`Missing value for ${name}`);
  return value;
}

function integerArgument(name: string, fallback: string, max: number) {
  const value = Number(argument(name, fallback));
  if (!Number.isSafeInteger(value) || value < 1 || value > max)
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  return value;
}

async function main() {
  const switches = new Set(["--dry-run", "--restart"]);
  const options = new Set([
    "--input",
    "--total",
    "--batch-size",
    "--philippines-share",
    "--checkpoint",
    "--owner-id",
  ]);
  for (let index = 2; index < process.argv.length; index++) {
    const argument = process.argv[index];
    if (switches.has(argument)) continue;
    if (!options.has(argument))
      throw new Error(`Unknown argument: ${argument}`);
    if (!process.argv[index + 1] || process.argv[index + 1].startsWith("--"))
      throw new Error(`Missing value for ${argument}`);
    index++;
  }
  const input = path.resolve(
    argument(
      "--input",
      path.join(__dirname, "../prisma/seed-assets/geography/places.jsonl"),
    ),
  );
  const total = integerArgument("--total", "2000000", 100000000);
  const batchSize = integerArgument("--batch-size", "500", 1000);
  const share = Number(argument("--philippines-share", "0.35"));
  const checkpointPath = path.resolve(
    argument("--checkpoint", path.join(path.dirname(input), "checkpoint.json")),
  );
  const dryRun = process.argv.includes("--dry-run");
  if (!fs.existsSync(input))
    throw new Error(
      "Place input is missing. Run python scripts/prepare_geographic_places.py first.",
    );
  const inputHash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(input))
    .digest("hex");
  const places = await loadGeographicPlaces(input);
  const plan = planGeographicCommunities(places, total, share);
  const summary = {
    communities: total,
    philippines: plan.philippinesCount,
    otherCountries: plan.worldCount,
    philippinePlaces: plan.philippines.length,
    worldwidePlaces: places.length,
    countries: new Set(places.map((place) => place.country)).size,
    maxCommunitiesPerPhilippinePlace: Math.ceil(
      plan.philippinesCount / (plan.philippines.length || 1),
    ),
    rowsToCreate: total * 3,
    batchSize,
    samples: [0, Math.max(0, plan.philippinesCount - 1), total - 1].map(
      (index) => {
        const record = geographicCommunityAt(plan, index, "preview");
        return {
          name: record.category.name,
          position: record.design.position,
          members: 0,
        };
      },
    ),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (dryRun) return;

  const prisma = new PrismaClient();
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const [readiness] = await prisma.$queryRaw<Array<{ ready: boolean }>>`
      SELECT COUNT(*) = 5 AS ready
      FROM pg_indexes
      WHERE schemaname = current_schema() AND indexname IN (
        'ChummeCategory_targetCountries_idx', 'ChummeCategory_createdAt_id_idx',
        'ChummeCategory_name_trgm_idx', 'ChummeCategoryDesign_position_x_idx',
        'ChummeCategoryDesign_position_y_idx'
      )
    `;
    if (!readiness?.ready) {
      throw new Error("Apply the geographic community browse migration before seeding so map and search queries stay bounded and indexed.");
    }
    const requestedOwner = argument("--owner-id", "");
    const owner = requestedOwner
      ? await prisma.user.findUnique({
          where: { id: requestedOwner },
          select: { id: true },
        })
      : await prisma.user.findFirst({
          where: { role: { in: ["SUPER_ADMIN", "ADMIN", "DEVELOPER"] } },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
    if (!owner)
      throw new Error(
        "No community owner found. Pass --owner-id for an existing account or create a staff account first.",
      );
    const databaseFingerprint = crypto
      .createHash("sha256")
      .update(process.env.DATABASE_URL || "")
      .digest("hex");
    const signature = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          version: 1,
          inputHash,
          total,
          share,
          ownerId: owner.id,
          databaseFingerprint,
          topics: GEOGRAPHIC_TOPICS,
        }),
      )
      .digest("hex");
    let nextIndex = 0;
    if (fs.existsSync(checkpointPath) && !process.argv.includes("--restart")) {
      const checkpoint = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
      if (checkpoint.signature !== signature)
        throw new Error(
          "Checkpoint belongs to another input/plan/owner. Use a separate --checkpoint or --restart to replay safely.",
        );
      nextIndex = checkpoint.nextIndex;
      if (
        !Number.isSafeInteger(nextIndex) ||
        nextIndex < 0 ||
        nextIndex > total
      )
        throw new Error("Invalid checkpoint position");
    }
    console.log(
      `Seeding from ${nextIndex.toLocaleString()} / ${total.toLocaleString()}. Ctrl+C finishes the current batch and saves progress.`,
    );
    const started = Date.now();
    const initialIndex = nextIndex;
    while (nextIndex < total && !stopping) {
      const end = Math.min(nextIndex + batchSize, total);
      const created = await writeGeographicBatch(
        prisma,
        plan,
        owner.id,
        nextIndex,
        end,
      );
      nextIndex = end;
      fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });
      const temporary = checkpointPath + ".tmp";
      fs.writeFileSync(
        temporary,
        JSON.stringify({
          signature,
          nextIndex,
          total,
          inputHash,
          ownerId: owner.id,
          updatedAt: new Date().toISOString(),
        }) + "\n",
      );
      fs.renameSync(temporary, checkpointPath);
      if (
        nextIndex % (batchSize * 20) === 0 ||
        nextIndex === total ||
        stopping
      ) {
        const rate = Math.round(
          ((nextIndex - initialIndex) * 1000) /
            Math.max(1, Date.now() - started),
        );
        console.log(
          `${nextIndex.toLocaleString()} / ${total.toLocaleString()} processed; ${rate}/s; last batch created ${created.communities} Circles`,
        );
      }
    }
    if (stopping) {
      console.log(
        "Stopped with progress saved. Run the same command to resume.",
      );
      process.exitCode = 130;
      return;
    }
    const where = { note: { startsWith: GEOGRAPHIC_MARKER }, deletedAt: null };
    const [communities, philippines, rooms] = await Promise.all([
      prisma.chummeCategory.count({ where }),
      prisma.chummeCategory.count({
        where: { ...where, targetCountries: { has: "PH" } },
      }),
      prisma.chummeSubCategory.count({ where }),
    ]);
    console.log(
      JSON.stringify({ verified: true, communities, philippines, rooms }),
    );
  } catch (error: any) {
    // Prisma initialization errors may contain connection details and query text.
    if (error.name === "PrismaClientInitializationError")
      throw new Error(
        "Cannot connect to the configured PostgreSQL database. Check the database service or VPN, then rerun to resume.",
      );
    throw error;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
