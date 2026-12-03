CREATE TABLE asset_folders (
  record jsonb NOT NULL,
  id text GENERATED ALWAYS AS (record->>'id') STORED PRIMARY KEY,
  owner_user_id text GENERATED ALWAYS AS (record->>'ownerUserId') STORED,
  parent_id text GENERATED ALWAYS AS (record->>'parentId') STORED REFERENCES asset_folders(id) ON DELETE RESTRICT
);
CREATE INDEX asset_folders_owner ON asset_folders(owner_user_id);
CREATE INDEX asset_folders_parent ON asset_folders(parent_id);
CREATE TABLE assets (
  record jsonb NOT NULL CHECK (record->>'kind' = 'upload' AND jsonb_typeof(record->'tags') = 'array'),
  id text GENERATED ALWAYS AS (record->>'id') STORED PRIMARY KEY,
  owner_user_id text GENERATED ALWAYS AS (record->>'ownerUserId') STORED,
  folder_id text GENERATED ALWAYS AS (record->>'folderId') STORED REFERENCES asset_folders(id) ON DELETE RESTRICT
);
CREATE INDEX assets_owner_created ON assets(owner_user_id, (record->>'createdAt') DESC);
CREATE INDEX assets_folder ON assets(folder_id);
CREATE INDEX assets_tags ON assets USING gin ((record->'tags'));
