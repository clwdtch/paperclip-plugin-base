-- Base plugin schema -- folders feature (PM-259, parent PM-256).
--
-- Forward-only, non-destructive increment on top of 0001_init.sql. Adds flat
-- (non-nested) folders and lets a document belong to at most one folder. Every
-- object is FULLY QUALIFIED to the plugin DB namespace
-- (plugin_paperclip_base_10764cb44c), exactly like 0001: the host migration
-- runner (@paperclipai/server validatePluginMigrationStatement) sets NO
-- search_path and does NO namespace templating, so it rejects every unqualified
-- object name with "Plugin migration objects must use fully qualified schema
-- names". The namespace is derived deterministically from the plugin id
-- (sha256), so it is identical on every install and safe to hard-code here. See
-- test/migration-namespace.test.mjs.
--
-- Runtime access still goes through ctx.db (which resolves the namespace
-- dynamically); the worker never hard-codes the hash. Every row carries
-- company_id so the worker isolates each company with a WHERE company_id = $1
-- filter. Backward compatible: existing documents get folder_id NULL (root / no
-- folder) and their CRUD is unchanged.
-- (Avoid apostrophes/single quotes in these comments: the host keyword scanner
-- treats a lone quote as a string literal and mis-parses.)

-- Folders -- flat groupings of documents. slug is the STABLE per-company
-- identifier (same slugify/deriveUniqueSlug rules as documents); name is the
-- human label a rename changes while the slug stays put. metadata is arbitrary
-- JSON. created_by/updated_by stamp the authoring/last-editing agent (nullable
-- for board-user edits). MVP is intentionally NON-nested: no parent_folder_id.
CREATE TABLE IF NOT EXISTS plugin_paperclip_base_10764cb44c.folders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL,
  slug                 text NOT NULL,
  name                 text NOT NULL,
  metadata             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_agent_id  uuid,
  updated_by_agent_id  uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- slug is unique per company -- the stable reference identity for a folder.
CREATE UNIQUE INDEX IF NOT EXISTS folders_company_slug_uniq
  ON plugin_paperclip_base_10764cb44c.folders (company_id, slug);
-- name ordering / lookup within a company (the default folder list order).
CREATE INDEX IF NOT EXISTS folders_company_name_idx
  ON plugin_paperclip_base_10764cb44c.folders (company_id, name);

-- Attach documents to at most one folder. NULLABLE and NULL by default so every
-- pre-existing document stays at the root (no folder). NOT destructive. No FK
-- constraint is declared -- delete-folder reparents documents to NULL in the
-- worker (SET folder_id = NULL) before removing the folder, so files are never
-- lost, and cross-table FKs inside the plugin namespace are avoided to keep the
-- migration minimal and forward-only.
ALTER TABLE plugin_paperclip_base_10764cb44c.documents
  ADD COLUMN IF NOT EXISTS folder_id uuid;

-- List/group a company documents by folder (and find a folder members fast when
-- reparenting on delete).
CREATE INDEX IF NOT EXISTS documents_company_folder_idx
  ON plugin_paperclip_base_10764cb44c.documents (company_id, folder_id);
