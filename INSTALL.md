# Installing the Base plugin (`paperclip.base`)

> **Board / instance-admin action required.** `POST /api/plugins/install` and
> `/enable` reject agent API keys with `403 "Board access required"`. The two
> commands below must be run by the board/CEO (or any instance-admin actor). The
> plugin is already built to an install-ready state on disk — no build step is
> needed before installing.

The plugin lives at: `/opt/paperclip/plugins/base`
Plugin key (from `manifest.id`): **`paperclip.base`**

## 1. Install (local path)

```bash
paperclipai plugin install /opt/paperclip/plugins/base --local
```

This reads `package.json#paperclipPlugin` and loads the already-built bundles:

| Bundle   | Path                |
|----------|---------------------|
| manifest | `./dist/manifest.js`|
| worker   | `./dist/worker.js`  |
| ui       | `./dist/ui/`        |

On install the host runs the migrations in `./migrations/` **in order** inside the
plugin's provisioned DB namespace (`plugin_paperclip_base_10764cb44c`):

- `0001_init.sql` — creates the `documents` table plus a **unique** index on
  `(company_id, slug)` (the stable reference identity) and helper indexes on
  `(company_id, title)` and `(company_id, updated_at DESC)`.
- `0002_folders.sql` — adds the flat-folders feature: a new `folders` table
  (unique `(company_id, slug)`) and a **nullable** `documents.folder_id` column
  (null = root / no folder) with an index on `(company_id, folder_id)`.

Both migrations are forward-only with no destructive ops, so **upgrading an
existing install is safe**: pre-existing documents keep `folder_id = NULL` (root)
and their CRUD/slug behavior is unchanged. Install/upgrade also materializes the
managed company skill **"Using the Base"** so agents discover the tools.

> **Upgrading an already-installed Base:** running `0002_folders.sql` against a
> live install is a plugin **upgrade** (a high-trust, migration-bearing action)
> and, like install/enable, is a board / instance-admin gate — perform it after
> QA signs off. See **§1a** for the exact command.

## 1a. Applying migration 0002 to an ALREADY-INSTALLED Base (upgrade) — REQUIRED FIX

**Symptom (board-reported, PM-256 → PM-262):** on a Base that was first installed
at `0.1.0` (schema `0001` only), the live worker now runs folder queries but the
DB still lacks `folders` / `documents.folder_id`, so calls fail:

```
Failed query: SELECT ... folder_id ... FROM plugin_paperclip_base_10764cb44c.documents ...
Failed query: SELECT slug FROM plugin_paperclip_base_10764cb44c.folders ...
```

**Confirmed root cause (verified against `@paperclipai/server`, host NOT modified):**

- The host decides which migrations to run **by diffing each migration file key
  against the `plugin_migrations` control table** (`plugin-database.js` →
  `applyMigrations`): any `migrations/*.sql` whose row is not `status='applied'`
  (matched by `checksum`) is executed; already-applied ones are skipped. **There
  is NO comparison of the manifest `version`** — bumping the version does not, by
  itself, trigger a migration.
- `applyMigrations` runs **only inside a full plugin activation**
  (`plugin-loader.js` `activatePlugin` step 2), which re-reads the manifest and
  `migrations/` dir fresh from disk. For a **local-path install the package is
  used in place**, so this on-disk `0002_folders.sql` is already visible to the
  host — no reinstall/copy needed.
- **Why 0002 never ran:** after `0002` + the folder worker code landed on disk,
  only the **worker subprocess was bounced** (hot reload → new worker.js with
  folder queries) — there was **no full deactivate+reactivate**, so
  `applyMigrations` was never invoked and the schema stayed at `0001`. The host
  source documents this exact failure mode at
  `plugin-lifecycle.js` (`restartWorker`): *"Bouncing the worker process alone
  leaves plugin schema out of sync with worker code whenever a hot reload adds a
  new migration, which makes downstream queries fail against missing tables."*
- **`upgradePlugin` does NOT run migrations itself** — it only updates the
  registry record; migrations come from the `activateReadyPlugin` that the
  lifecycle `upgrade`/`enable` performs afterward.

**Deterministic fix — trigger a full re-activation so `applyMigrations` runs.**
`0002_folders.sql` is forward-only and fully idempotent (`CREATE TABLE/INDEX IF
NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`), so it is safe to (re)run against the
existing `0001` install.

**Recommended (board / instance-admin) — upgrade to `0.2.0`:** this bumps the
stored registry version + registers the 4 new folder tools **and** re-activates
(applying `0002`). The plugin has been rebuilt on disk to `0.2.0`.

```bash
# CLI:
paperclipai plugin upgrade paperclip.base

# or raw API (instance-admin token; the route resolves the plugin key):
curl -X POST "$PAPERCLIP_API/api/plugins/paperclip.base/upgrade" \
  -H "Authorization: Bearer $INSTANCE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" -d '{}'
```

**Equivalent minimal alternative — disable then enable** (re-activation also runs
`applyMigrations`; does not update the stored version/tool list):

```bash
paperclipai plugin disable paperclip.base
paperclipai plugin enable  paperclip.base
```

**Verify 0002 applied** (namespace `plugin_paperclip_base_10764cb44c`): the
`folders` table and `documents.folder_id` column now exist, and
`plugin_migrations` shows `0002_folders.sql` with `status='applied'`. Then the
board-reported queries succeed and the QA sibling issue can do live UI verify.

## 2. Enable

```bash
paperclipai plugin enable paperclip.base
```

## 3. Verify in the UI

- **Sidebar:** a **Base** link appears in the company sidebar.
- **Page:** it opens `/:company/base` — a searchable file list on the left
  (search by title/slug/content, filter by tag) and, on the right, either a file
  viewer (content + slug + tags + "Edit"/"Delete") or the create/edit form
  (title, optional slug, tags, markdown content).

## 4. Verify the agent tools + slug flow

Any company agent can call the Base tools (namespaced by plugin id). Files:
`base_list_files`, `base_get_file`, `base_create_file`, `base_update_file`,
`base_delete_file`. Folders: `base_create_folder`, `base_list_folders`,
`base_update_folder`, `base_delete_folder`. A quick round-trip: `base_create_file`
(title → auto-derived slug) → `base_list_files` (search/tag/`folderId`) →
`base_get_file` (by slug) → `base_update_file` → `base_delete_file`.

**Folders round-trip:** `base_create_folder` (name → auto-derived slug) →
`base_update_file` with `patch.folder_id` to move a file into it →
`base_list_files` with `folderId` (or `unfiled` for root) → `base_delete_folder`
(files inside are reparented to the root, never deleted).

**Slug flow (the point of the plugin):** a user authors a file, notes its slug
(shown next to every file in the UI), and cites it in an agent instruction/task —
e.g. *"consulte a Base: onboarding-checklist"*. The agent then calls
`base_get_file` with that slug to read the canonical content.

## Data model (`documents`)

| Column                | Type          | Notes                                         |
|-----------------------|---------------|-----------------------------------------------|
| `id`                  | uuid PK       | `gen_random_uuid()`                           |
| `company_id`          | uuid NOT NULL | company scope on every row                    |
| `slug`                | text NOT NULL | stable identifier; **unique per company**     |
| `title`               | text NOT NULL | human title                                   |
| `content`             | text NOT NULL | markdown body, default `''`                   |
| `tags`                | text[] NOT NULL | default `{}`                                |
| `metadata`            | jsonb NOT NULL  | default `{}`                                |
| `folder_id`           | uuid          | folder it belongs to; **NULL = root** (0002)  |
| `created_by_agent_id` | uuid          | agent who created it (nullable)               |
| `updated_by_agent_id` | uuid          | agent who last edited it (nullable)           |
| `created_at`          | timestamptz   | default `now()`                               |
| `updated_at`          | timestamptz   | default `now()`; bumped on update             |

## Data model (`folders`, added in 0002)

| Column                | Type          | Notes                                         |
|-----------------------|---------------|-----------------------------------------------|
| `id`                  | uuid PK       | `gen_random_uuid()`                           |
| `company_id`          | uuid NOT NULL | company scope on every row                    |
| `slug`                | text NOT NULL | stable identifier; **unique per company**     |
| `name`                | text NOT NULL | human folder name (renameable; slug is stable)|
| `metadata`            | jsonb NOT NULL  | default `{}`                                |
| `created_by_agent_id` | uuid          | agent who created it (nullable)               |
| `updated_by_agent_id` | uuid          | agent who last edited it (nullable)           |
| `created_at`          | timestamptz   | default `now()`                               |
| `updated_at`          | timestamptz   | default `now()`; bumped on update             |

Folders are **flat** (no nesting). Deleting a folder reparents its files to the
root (`documents.folder_id = NULL`) and never deletes the files.

## Capabilities requested (least privilege)

```
database.namespace.migrate   # provision the documents + folders tables
database.namespace.read      # read documents/folders + whitelisted public.agents
database.namespace.write     # insert/update/delete documents + folders
agents.read                  # resolve created-by / updated-by agent names
agent.tools.register         # the Base file + folder tools
skills.managed               # install the "Using the Base" skill
ui.page.register             # the Base page
ui.sidebar.register          # the Base sidebar link
```

## Rebuilding (only if source changes)

```bash
cd /opt/paperclip/plugins/base
node ./esbuild.config.mjs   # builds worker + manifest + ui + base-core into dist/
node --test                 # runs the harness CRUD tests + pure-logic unit tests
```

## QA / browser verification

End-to-end UI verification (rendering the page, clicking through create → view →
edit → delete in a browser, and confirming the slug flow with a real agent) needs
the plugin **installed + enabled** by the board first, then a QA pass. Hand that
off to QA with this INSTALL as the setup script.
