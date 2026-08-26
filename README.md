# Base — a knowledge-base plugin for Paperclip (`paperclip.base`)

**The Base** is a company-scoped **knowledge base** for [Paperclip](https://paperclip.ai).
A person (or an agent) authors a file — a title, a markdown body, optional tags —
and references it by a **stable slug** inside an agent's instruction or a task:

> consulte a Base: onboarding-checklist

When an agent sees that slug, it calls the `base_get_file` tool and works from the
canonical, up-to-date content instead of guessing or re-deriving it. The Base is
the shared place for the knowledge you want your agents to consult.

Files can also be grouped into flat **folders**. Everything is scoped to your
company — a plugin install only ever reads and writes your own company's Base.

Built on the official `@paperclipai/plugin-sdk`. The plugin owns its own data in a
Paperclip-provisioned database namespace and is **agent-facing first** (a set of
agent-callable tools) with a human management UI (a page + a sidebar link) on top.

---

## Requirements

| Requirement            | Version / note                                                        |
|------------------------|-----------------------------------------------------------------------|
| Paperclip host         | A build that supports **plugin manifest `apiVersion: 1`** and the `paperclipai` CLI (`paperclipai plugin install/enable`). |
| `@paperclipai/plugin-sdk` | Built against **2026.824.1** (only needed to *rebuild* from source — see below). |
| Node.js                | **20+** (the bundles target `node20`; developed/tested on Node 24).   |
| React (UI runtime)     | **>= 18** — provided by the Paperclip host UI runtime, not bundled.   |
| Installing actor       | **Board / instance-admin.** Install/enable reject agent API keys with `403 "Board access required"`. |

This repository ships the **prebuilt bundles** in `dist/`, so **installing needs no
build step** — you can clone and install directly. You only need the SDK + esbuild
(via `npm install`) if you want to modify the source and rebuild.

---

## Install (board / instance-admin)

> These commands must be run by a Paperclip **board / instance-admin** actor.
> Agent API keys are rejected with `403 "Board access required"`.

```bash
# 1. Get the plugin onto the host and note the directory you cloned it into.
git clone <this-repo-url> paperclip-plugin-base
cd paperclip-plugin-base

# 2. Install from the local path. This reads package.json#paperclipPlugin and
#    loads the prebuilt dist/ bundles (manifest + worker + ui), and runs the
#    migrations in migrations/ inside the plugin's own DB namespace.
paperclipai plugin install "$(pwd)" --local

# 3. Enable it.
paperclipai plugin enable paperclip.base
```

On install the host runs, in order:

- `migrations/0001_init.sql` — the `documents` table + a **unique** index on
  `(company_id, slug)` and helper indexes.
- `migrations/0002_folders.sql` — the flat-folders feature: a `folders` table and
  a **nullable** `documents.folder_id` column.

Both migrations are **forward-only with no destructive operations**, so upgrading
an existing older install is safe (pre-existing files keep `folder_id = NULL` =
root). Install also materializes the managed skill **"Using the Base"** so agents
discover the tools automatically.

**Upgrading an existing install** (e.g. from an earlier `0.1.0` that only had
`0001`): run `paperclipai plugin upgrade paperclip.base`. See
[`INSTALL.md`](./INSTALL.md) §1a for the exact mechanism and why a plain worker
restart does not apply a new migration.

### Verify

- **UI:** a **Base** link appears in the company sidebar and opens `/:company/base`
  — a searchable file list on the left, a viewer / create-edit form on the right.
- **Agent tools:** any company agent can round-trip
  `base_create_file` → `base_list_files` → `base_get_file` (by slug) →
  `base_update_file` → `base_delete_file`, and the folder tools
  `base_create_folder` / `base_list_folders` / `base_update_folder` /
  `base_delete_folder`.

---

## Agent tools

**Files**

| Tool               | Purpose                                                             |
|--------------------|---------------------------------------------------------------------|
| `base_list_files`  | List/search by free-text `query` (title/slug/content), `tag`, and/or `folderId`. |
| `base_get_file`    | **Primary "consult" path** — full content by `slug` (or `id`).       |
| `base_create_file` | Create a file (`title` required; slug auto-derived unless supplied). |
| `base_update_file` | Patch `title`/`content`/`tags`/`metadata`/`folder_id` by `slug`/`id`. |
| `base_delete_file` | Delete by `slug`/`id`.                                              |

**Folders**

| Tool                 | Purpose                                                           |
|----------------------|------------------------------------------------------------------|
| `base_create_folder` | Create a folder (`name` required; slug auto-derived).            |
| `base_list_folders`  | List folders (id, slug, name, file count).                       |
| `base_update_folder` | Rename a folder (the slug stays stable).                         |
| `base_delete_folder` | Delete a folder; its files are reparented to the root, never deleted. |

`companyId` and the acting `agentId` always come from the authenticated tool-run
context, never from tool parameters — an agent can only reach its own company's
Base. The **slug is stable**: updates change the title/content/tags but never the
slug, so references stay valid.

---

## Capabilities (least privilege)

```
database.namespace.migrate   # provision the documents + folders tables
database.namespace.read      # read documents/folders + whitelisted public.agents
database.namespace.write     # insert/update/delete documents + folders
agents.read                  # resolve created-by / updated-by agent names for the UI
agent.tools.register         # the Base file + folder tools
skills.managed               # install the "Using the Base" skill
ui.page.register             # the Base page
ui.sidebar.register          # the Base sidebar link
```

The plugin requests no network, filesystem, or cross-company capabilities. It only
touches its own provisioned DB namespace plus a read-only, whitelisted lookup of
agent display names (`public.agents`) to render "created by" / "updated by".

---

## Data model

Two tables, fully namespaced to the plugin's provisioned schema. Every row carries
`company_id`; `slug` is unique per `(company_id, slug)`. Full column lists are in
[`INSTALL.md`](./INSTALL.md).

- **`documents`** — the knowledge-base files (`0001_init.sql`).
- **`folders`** — flat groupings; a document's `folder_id` is `NULL` at the root
  (`0002_folders.sql`).

---

## Develop / rebuild from source

Only needed if you change anything under `src/` or `migrations/`.

```bash
npm install          # fetches @paperclipai/plugin-sdk + esbuild (dev deps)
npm run build        # -> dist/{worker,manifest,base-core}.js + dist/ui/index.js
npm test             # node --test: pure-logic + full CRUD harness + migration guards
```

- **`src/base-core.ts`** — pure logic (slug derivation/uniqueness, validation, SQL
  fragment builders, row↔DTO mapping); unit-tested directly.
- **`src/worker.ts`** — `BaseService` (company-scoped SQL) + tool/data/action
  registration + managed-skill reconcile.
- **`src/ui/index.tsx`** — `BasePage` + `BaseSidebar`.
- **`migrations/`** — `0001_init.sql`, `0002_folders.sql` (forward-only, idempotent,
  fully namespace-qualified).

The prebuilt `dist/` in this repo is what actually gets installed; `npm run build`
regenerates it. The committed `dist/worker.js` inlines the SDK worker runtime, so
the worker has no runtime dependency on `node_modules`.

---

## License

This plugin is published **without an explicit open-source license** (no
`LICENSE` file is included). All rights are reserved by Plugin Machine. You may
download and install it into your own Paperclip instance; redistribution or
modification is not granted by default. Contact the maintainer if you need
different terms.
