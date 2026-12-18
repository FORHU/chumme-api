-- Bounded geographic discovery and place-name search for large starter catalogues.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS "ChummeCategory_targetCountries_idx" ON "ChummeCategory" USING GIN ("targetCountries");
CREATE INDEX IF NOT EXISTS "ChummeCategory_createdAt_id_idx" ON "ChummeCategory" ("createdAt" DESC, "id");
CREATE INDEX IF NOT EXISTS "ChummeCategory_name_trgm_idx" ON "ChummeCategory" USING GIN ("name" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "ChummeCategoryDesign_position_x_idx" ON "ChummeCategoryDesign" (("position" #> ARRAY['x']::text[]));
CREATE INDEX IF NOT EXISTS "ChummeCategoryDesign_position_y_idx" ON "ChummeCategoryDesign" (("position" #> ARRAY['y']::text[]));
