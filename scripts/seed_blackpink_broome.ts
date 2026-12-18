import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import {
  BROOME,
  BLACKPINK_COMMUNITY_NAME,
  planBlackpinkBroome,
  purgeBlackpinkBroome,
  seedBlackpinkBroome,
} from "../prisma/seeders/blackpinkBroome.seeder";

/**
 * Creates (or updates) the "Black Pink" community pinned on Broome, Western
 * Australia, holding only the BLACKPINK items from the existing seeders.
 *
 *   npm run db:seed:blackpink -- --dry-run      print what would be seeded; no DB connection
 *   npm run db:seed:blackpink                   seed / update (idempotent)
 *   npm run db:seed:blackpink -- --with-links   also post the curated BLACKPINK clips in the lounge
 *   npm run db:seed:blackpink -- --adopt        take over an existing "Black Pink" not made by this seeder
 *   npm run db:seed:blackpink -- --purge        remove everything this seeder created
 *
 * Check DATABASE_URL first: the staging database is shared with other projects.
 */
async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--dry-run")) {
    const plan = planBlackpinkBroome();
    console.log(
      `"${BLACKPINK_COMMUNITY_NAME}" → ${BROOME.city}, ${BROOME.region} [${BROOME.lng}, ${BROOME.lat}]`,
    );
    console.log(
      `Artists:  ${plan.artists.map((a) => `${a.name} (${a.id})`).join(", ")}`,
    );
    console.log(
      `Albums:   ${plan.albums.map((a) => a.album).join(", ") || "none"}`,
    );
    console.log(
      `Personas: ${plan.personas.map((p) => p.name).join(", ") || "none"} (${plan.personaFiles.length} files)`,
    );
    console.log(`Channels: ${plan.channelId.join(", ") || "none"}`);
    console.log(`Rooms:    ${plan.rooms.map((r) => r.name).join(", ")}`);
    console.log(
      `Links:    ${plan.links.length} usable, ${plan.skippedLinks.length} skipped`,
    );
    for (const s of plan.skippedLinks)
      console.log(`  - skipped ${s.url} (${s.reason})`);
    return;
  }

  const prisma = new PrismaClient();
  try {
    if (args.includes("--purge")) {
      await purgeBlackpinkBroome(prisma);
      return;
    }
    await seedBlackpinkBroome(prisma, {
      adopt: args.includes("--adopt"),
      withLinks: args.includes("--with-links"),
    });
  } catch (error) {
    console.error("❌ Black Pink seeding failed:", error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main();
