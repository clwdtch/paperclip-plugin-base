// src/manifest.ts
var BASE_SKILL_MARKDOWN = `---
name: using-the-base
description: How to consult and manage the company knowledge base (the Base) with the plugin tools, and how users reference files by slug.
---

# Using the Base

The Base plugin owns a company-scoped **knowledge base** of files. Each file has
a **stable slug** \u2014 a short identifier that never changes \u2014 plus a title, a
markdown body, and tags. Users cite that slug in an agent instruction or task:

> consulte a Base: onboarding-checklist

When an instruction/task references the Base by slug, **read that file first**
before acting, so you use the canonical, up-to-date source instead of guessing.

## Tools

Read (the primary path \u2014 "consult the Base"):
- \`base_get_file\` \u2014 return a file's full content by \`slug\` (or \`id\`). This is
  what you call when an instruction cites a slug.
- \`base_list_files\` \u2014 list/search files by free-text \`query\` and/or \`tag\`
  (returns slug, title, tags, updated_at). Use it to discover the right slug.

Write:
- \`base_create_file\` \u2014 create a file. \`title\` is required; the \`slug\` is
  auto-derived from the title (and made unique) unless you pass an explicit one.
- \`base_update_file\` \u2014 patch \`title\` / \`content\` / \`tags\` / \`metadata\` /
  \`folder_id\` by \`slug\` or \`id\`. The slug itself is stable and is not changed
  by an update.
- \`base_delete_file\` \u2014 remove a file by \`slug\` or \`id\`.

## Folders

Files can be grouped into flat (non-nested) folders. A file with no folder lives
at the root. Folders have a stable per-company \`slug\` just like files.

- \`base_list_folders\` \u2014 list folders (slug, name, file count).
- \`base_create_folder\` \u2014 create a folder (\`name\` required; slug auto-derived).
- \`base_update_folder\` \u2014 rename a folder (the slug stays stable).
- \`base_delete_folder\` \u2014 delete a folder. Files inside are NOT deleted; they are
  moved back to the root.
- To move a file into or out of a folder, call \`base_update_file\` with
  \`patch.folder_id\` set to the folder id (or \`null\` for the root).
- \`base_list_files\` accepts a \`folderId\` filter (a folder id, or \`unfiled\`
  for root files with no folder).

## Referencing files

Tell users they can point any agent at a file with a phrase like
"consulte a Base: <slug>". The slug is shown next to every file in the Base UI.
All files are scoped to your company \u2014 you can only read and write your own
company's Base.
`;
var manifest = {
  id: "paperclip.base",
  apiVersion: 1,
  version: "0.2.0",
  displayName: "Base",
  description: "Company-scoped knowledge base: users author files that agents consult by a stable slug, with full CRUD via agent tools and a management UI.",
  author: "PluginEngineer",
  categories: ["workspace", "ui"],
  capabilities: [
    "database.namespace.migrate",
    "database.namespace.read",
    "database.namespace.write",
    "agents.read",
    "agent.tools.register",
    "skills.managed",
    "ui.page.register",
    "ui.sidebar.register"
  ],
  database: {
    migrationsDir: "migrations",
    // Read agent display names to render "created by" / "updated by".
    coreReadTables: ["agents"]
  },
  tools: [
    {
      name: "base_list_files",
      displayName: "List Base files",
      description: "List or search the company knowledge base (the Base). Optional free-text query (matches title/slug/content) and tag filter. Returns each file's slug, title, tags, and updated_at \u2014 use it to discover the slug of a file to read.",
      parametersSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Free-text match on title/slug/content." },
          tag: { type: "string", description: "Return only files carrying this tag." },
          folderId: {
            type: "string",
            description: "Restrict to a folder id, or the literal 'unfiled' for root files with no folder."
          },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "Max rows (default 20)." }
        },
        additionalProperties: false
      }
    },
    {
      name: "base_get_file",
      displayName: "Get Base file",
      description: "Fetch a single Base file's full content (title, markdown body, tags, metadata) by slug or id. This is the primary path when an instruction/task cites a slug ('consulte a Base: <slug>').",
      parametersSchema: {
        type: "object",
        properties: {
          slug: { type: "string", description: "Stable slug of the file." },
          id: { type: "string", description: "File UUID (alternative to slug)." }
        },
        additionalProperties: false
      }
    },
    {
      name: "base_create_file",
      displayName: "Create Base file",
      description: "Create a new Base file. title is required; slug is auto-derived from the title (and de-duplicated) unless an explicit slug is supplied.",
      parametersSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Required human title." },
          slug: { type: "string", description: "Optional explicit stable slug; auto-derived from title if omitted." },
          content: { type: "string", description: "Markdown body. Defaults to empty." },
          tags: { type: "array", items: { type: "string" } },
          metadata: { type: "object", description: "Arbitrary JSON metadata." }
        },
        required: ["title"],
        additionalProperties: false
      }
    },
    {
      name: "base_update_file",
      displayName: "Update Base file",
      description: "Patch fields on an existing Base file (title, content, tags, metadata, folder_id) by slug or id. The slug is stable and is not changed by an update. Set folder_id to a folder id to move the file into that folder, or to null to move it back to the root.",
      parametersSchema: {
        type: "object",
        properties: {
          slug: { type: "string" },
          id: { type: "string" },
          patch: {
            type: "object",
            properties: {
              title: { type: "string" },
              content: { type: "string" },
              tags: { type: "array", items: { type: "string" } },
              metadata: { type: "object" },
              folder_id: {
                type: ["string", "null"],
                description: "Move the file into this folder (must belong to the same company), or null to move it to the root."
              }
            },
            additionalProperties: false
          }
        },
        required: ["patch"],
        additionalProperties: false
      }
    },
    {
      name: "base_delete_file",
      displayName: "Delete Base file",
      description: "Delete a Base file by slug or id.",
      parametersSchema: {
        type: "object",
        properties: {
          slug: { type: "string" },
          id: { type: "string" }
        },
        additionalProperties: false
      }
    },
    {
      name: "base_create_folder",
      displayName: "Create Base folder",
      description: "Create a folder to group Base files. name is required; slug is auto-derived from the name (and de-duplicated) unless an explicit slug is supplied.",
      parametersSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Required human folder name." },
          slug: { type: "string", description: "Optional explicit stable slug; auto-derived from name if omitted." }
        },
        required: ["name"],
        additionalProperties: false
      }
    },
    {
      name: "base_list_folders",
      displayName: "List Base folders",
      description: "List the company Base folders. Returns each folder's id, slug, name, and the count of files it contains.",
      parametersSchema: { type: "object", properties: {}, additionalProperties: false }
    },
    {
      name: "base_update_folder",
      displayName: "Rename Base folder",
      description: "Rename a Base folder (change its display name) by slug or id. The slug is stable and is not changed.",
      parametersSchema: {
        type: "object",
        properties: {
          slug: { type: "string" },
          id: { type: "string" },
          name: { type: "string", description: "New folder name." },
          patch: {
            type: "object",
            properties: { name: { type: "string" } },
            additionalProperties: false
          }
        },
        additionalProperties: false
      }
    },
    {
      name: "base_delete_folder",
      displayName: "Delete Base folder",
      description: "Delete a Base folder by slug or id. Files inside are NOT deleted \u2014 they are moved back to the root (no folder).",
      parametersSchema: {
        type: "object",
        properties: {
          slug: { type: "string" },
          id: { type: "string" }
        },
        additionalProperties: false
      }
    }
  ],
  skills: [
    {
      skillKey: "using-the-base",
      displayName: "Using the Base",
      slug: "using-the-base",
      description: "How to consult and manage the company knowledge base by slug with the Base plugin tools.",
      markdown: BASE_SKILL_MARKDOWN
    }
  ],
  entrypoints: {
    worker: "./dist/worker.js",
    ui: "./dist/ui"
  },
  ui: {
    slots: [
      {
        type: "page",
        id: "base",
        displayName: "Base",
        exportName: "BasePage",
        routePath: "base"
      },
      {
        type: "sidebar",
        id: "base-link",
        displayName: "Base",
        exportName: "BaseSidebar"
      }
    ]
  }
};
var manifest_default = manifest;
export {
  manifest_default as default
};
//# sourceMappingURL=manifest.js.map
