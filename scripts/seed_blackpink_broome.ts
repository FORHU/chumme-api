import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { prepareVoiceClips } from "../prisma/seeders/voiceNotes";
import {
  BLACKPINK_VOICE_DIR,
  BROOME,
  BLACKPINK_COMMUNITY_NAME,
  planBlackpinkBroome,
  planBlackpinkChat,
  purgeBlackpinkBroome,
  seedBlackpinkBroome,
} from "../prisma/seeders/blackpinkBroome.seeder";

/**
 * Creates (or updates) the "BLACKPINK Broome" community pinned on Broome,
 * Western Australia, holding only the BLACKPINK items from the existing seeders.
 *
 *   npm run db:seed:blackpink -- --dry-run      print what would be seeded; no DB connection
 *                                               (add --with-chat to validate the chat script too)
 *   npm run db:seed:blackpink                   seed / update (idempotent)
 *   npm run db:seed:blackpink -- --with-links   also post the curated BLACKPINK clips in the lounge
 *   npm run db:seed:blackpink -- --with-chat    also post the scripted fan chat (blackpinkChat.data.ts)
 *                                               as the @chumme.local personas, who become room MEMBERs
 *   npm run db:seed:blackpink -- --with-voices  also post the AI-generated voice notes in
 *                                               prisma/seed-assets/voice/blackpink/ (uploads to S3)
 *   npm run db:seed:blackpink -- --adopt       take over an existing "BLACKPINK Broome" not made by this seeder
 *   npm run db:seed:blackpink -- --purge        remove only rows this seeder wrote (keeps anything others added)
 *
 * Check DATABASE_URL first: the staging database is shared with other projects.
 */
async function main() {
  const args = process.argv.slice(2);
  const withChat = args.includes("--with-chat");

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

    if (withChat) {
      const chat = planBlackpinkChat(plan);
      console.log(
        `Chat:     ${chat.messages.length} messages in ${chat.rooms.length} rooms`,
      );
      for (const r of chat.rooms) {
        console.log(
          `  - ${r.key}: ${r.topLevel} top-level, ${r.replies} replies, ${r.reactions} reactions, ${r.members.length} members`,
        );
      }
      if (chat.errors.length > 0) {
        console.error(`❌ Chat script has ${chat.errors.length} error(s):`);
        for (const e of chat.errors) console.error(`  - ${e}`);
        process.exitCode = 1;
      } else {
        console.log("Chat:     valid");
      }
    }
    return;
  }

  const prisma = new PrismaClient();
  try {
    if (args.includes("--purge")) {
      await purgeBlackpinkBroome(prisma);
      return;
    }
    const voiceClips = args.includes("--with-voices")
      ? await prepareVoiceClips(prisma, BLACKPINK_VOICE_DIR)
      : undefined;
    await seedBlackpinkBroome(prisma, {
      adopt: args.includes("--adopt"),
      withLinks: args.includes("--with-links"),
      withChat,
      voiceClips,
    });
  } catch (error) {
    console.error(`❌ ${BLACKPINK_COMMUNITY_NAME} seeding failed:`, error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main();
