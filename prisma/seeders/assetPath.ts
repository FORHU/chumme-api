import fs from "fs";
import path from "path";

/**
 * Resolve a path inside `prisma/seed-assets/`.
 *
 * Under ts-node the seeders run from `prisma/seeders/`, so `__dirname/..` is
 * right. Once compiled they run from `dist/prisma/seeders/`, and `tsc` copies no
 * audio or JSON there — which is the case when a seeder is triggered through the
 * admin seed endpoint on a deployed server. Falling back to the working
 * directory (the api package root in the container) finds the real folder.
 */
export function seedAssetPath(...parts: string[]): string {
  const candidates = [
    path.join(__dirname, "..", "seed-assets", ...parts),
    path.join(process.cwd(), "prisma", "seed-assets", ...parts),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}
