-- Template center: a template is a GENERATION RECIPE (one material + theme/style
-- + composition constraints + typed copy slots), not a layout document.
-- Seeds (origin='seed') are code-owned and upserted at boot; user templates keep
-- their creator in user_id. See server/src/templates/model.ts.

CREATE TABLE IF NOT EXISTS templates (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  material_id       TEXT NOT NULL,
  theme             TEXT NOT NULL DEFAULT '',
  style             TEXT NOT NULL DEFAULT '',
  composition_notes TEXT NOT NULL DEFAULT '',
  text_slots        JSONB NOT NULL DEFAULT '[]'::jsonb,
  origin            TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('seed', 'user')),
  schema_version    INTEGER NOT NULL DEFAULT 1,
  preview_task_id   TEXT NULL,
  user_id           TEXT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_templates_material ON templates (material_id);
CREATE INDEX IF NOT EXISTS idx_templates_theme ON templates (theme);
CREATE INDEX IF NOT EXISTS idx_templates_user_id ON templates (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_templates_origin ON templates (origin);
