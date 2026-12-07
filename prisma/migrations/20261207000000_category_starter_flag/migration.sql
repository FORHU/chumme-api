-- Marks generated geographic starter Circles so browse can list real Circles
-- first. Adding a column with a constant default is metadata-only in
-- PostgreSQL 11+, so every existing row starts as a starter without a table
-- rewrite. New rows default to false, and only the few hundred real Circles
-- (no geography seed marker) are then updated.
ALTER TABLE "ChummeCategory" ADD COLUMN "isStarter" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ChummeCategory" ALTER COLUMN "isStarter" SET DEFAULT false;
UPDATE "ChummeCategory"
SET "isStarter" = false
WHERE "note" IS NULL OR "note" NOT LIKE '[seeded:geography:v1]%';

CREATE INDEX "ChummeCategory_isStarter_createdAt_id_idx" ON "ChummeCategory" ("isStarter", "createdAt" DESC, "id");
