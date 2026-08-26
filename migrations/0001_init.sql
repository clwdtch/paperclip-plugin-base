-- Base plugin schema (PM-239, parent PM-238).
--
-- Every object is FULLY QUALIFIED to the plugin DB namespace
-- (plugin_paperclip_base_10764cb44c). The host migration runner
-- (@paperclipai/server validatePluginMigrationStatement) sets NO search_path and
-- does NO namespace templating: it rejects every unqualified object name with
-- "Plugin migration objects must use fully qualified schema names". The namespace
-- is derived deterministically from the plugin id (sha256), so it is identical on
-- every install and safe to hard-code here. See test/migration-namespace.test.mjs.
--
-- Runtime access goes through ctx.db, which resolves the namespace dynamically:
-- ctx.db.query (SELECT) and ctx.db.execute (INSERT/UPDATE/DELETE). The worker must
-- NOT hard-code the namespace -- it uses ctx.db.namespace. Every row carries
-- company_id so the worker can isolate each company Base with a
-- `WHERE company_id = $1` filter (forward-only migration; no destructive ops).

-- Documents -- the knowledge-base files. slug is the STABLE identifier a user
-- cites in an agent instruction/task ("consulte a Base: <slug>"); it is unique
-- per company. content holds the markdown body. created_by/updated_by stamp the
-- agent who authored/last-edited the file (nullable for board-user edits).
-- (Avoid apostrophes/single quotes in these comments: the host keyword scanner
-- treats a lone quote as a string literal and mis-parses.)
CREATE TABLE IF NOT EXISTS plugin_paperclip_base_10764cb44c.documents (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL,
  slug                 text NOT NULL,
  title                text NOT NULL,
  content              text NOT NULL DEFAULT '',
  tags                 text[] NOT NULL DEFAULT '{}',
  metadata             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_agent_id  uuid,
  updated_by_agent_id  uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- slug is unique per company -- this is the reference identity the user cites.
CREATE UNIQUE INDEX IF NOT EXISTS documents_company_slug_uniq
  ON plugin_paperclip_base_10764cb44c.documents (company_id, slug);
-- title lookups / ordering within a company.
CREATE INDEX IF NOT EXISTS documents_company_title_idx
  ON plugin_paperclip_base_10764cb44c.documents (company_id, title);
-- recency ordering for the default file list.
CREATE INDEX IF NOT EXISTS documents_company_updated_idx
  ON plugin_paperclip_base_10764cb44c.documents (company_id, updated_at DESC);
