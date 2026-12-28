import crypto from "crypto";
import { UserRole } from "@prisma/client";
import { prisma } from "../utils/prisma";
import logger from "../utils/logger";

/**
 * The User row Chumme's answers in Circle rooms are written by.
 *
 * RoomMessage.authorId is a foreign key, so the assistant has to be a real
 * user. It lives on the unroutable `@chumme.local` domain like the seeded
 * personas: it never gets mail, community metrics already leave it out, and
 * its password is a random secret nobody holds, so nobody can sign in as it.
 *
 * Created on first use, so a fresh database needs no seed step.
 */
export const ASSISTANT_EMAIL = "assistant@chumme.local";
export const ASSISTANT_NAME = "Chumme";

/** Wanted first; the second is used if a real person already took `chumme`. */
const USERNAMES = ["chumme", "chumme.ai"];

export interface AssistantUser {
  id: string;
  username: string;
  name: string;
}

let cached: Promise<AssistantUser> | null = null;

/**
 * The assistant's id, username and name. Looked up (or created) once per
 * process; a failed lookup is retried on the next call.
 */
export function assistantUser(): Promise<AssistantUser> {
  if (!cached) {
    cached = findOrCreate().catch((err) => {
      cached = null;
      throw err;
    });
  }
  return cached;
}

/** Same shape as an author in RoomMessageRepo's `messageInclude`. */
export async function assistantAuthor() {
  const user = await assistantUser();
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    avatarId: null,
    avatar: null,
  };
}

async function findOrCreate(): Promise<AssistantUser> {
  const select = { id: true, username: true, name: true } as const;
  const existing = await prisma.user.findUnique({
    where: { email: ASSISTANT_EMAIL },
    select,
  });
  if (existing) return { ...existing, name: existing.name ?? ASSISTANT_NAME };

  const taken = await prisma.user.findMany({
    where: { username: { in: USERNAMES } },
    select: { username: true },
  });
  const username = USERNAMES.find((u) => !taken.some((t) => t.username === u));
  if (!username) {
    throw new Error(
      `[ChummeAssistant] usernames ${USERNAMES.join(", ")} are all taken`,
    );
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto
    .pbkdf2Sync(
      crypto.randomBytes(32).toString("hex"),
      salt,
      1000,
      64,
      "sha512",
    )
    .toString("hex");

  try {
    const created = await prisma.user.create({
      data: {
        email: ASSISTANT_EMAIL,
        username,
        name: ASSISTANT_NAME,
        password: `${salt}:${hash}`,
        role: UserRole.USER,
        isEmailVerified: true,
        onboardingCompleted: true,
      },
      select,
    });
    logger.info(`[ChummeAssistant] created assistant user @${username}`);
    return { ...created, name: created.name ?? ASSISTANT_NAME };
  } catch (err) {
    // Two API processes racing on first use: the other one won.
    const raced = await prisma.user.findUnique({
      where: { email: ASSISTANT_EMAIL },
      select,
    });
    if (raced) return { ...raced, name: raced.name ?? ASSISTANT_NAME };
    throw err;
  }
}
