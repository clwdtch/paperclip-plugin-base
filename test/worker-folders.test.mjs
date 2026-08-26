import test from "node:test";
import assert from "node:assert/strict";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import plugin from "../dist/worker.js";
import manifest from "../dist/manifest.js";

const COMPANY = "company-1";
const OTHER_COMPANY = "company-2";
const AGENT = "agent-ada";

// --- In-memory Postgres stand-in that understands BOTH tables ---------------
// The default harness ctx.db only records SQL and returns []. To exercise the
// folder tools end-to-end (create -> list -> rename -> move files -> delete with
// reparenting) plus company isolation, we back ctx.db with a tiny store that
// understands exactly the statements BaseService emits against documents AND
// folders. Statements are routed by the table they name (`.folders` /
// `.documents`), and folder/document filters are read back out of the SQL text.

function parsePgArray(literal) {
  if (typeof literal !== "string" || literal === "{}" || literal === "") return [];
  const inner = literal.slice(1, -1);
  const out = [];
  const re = /"((?:\\.|[^"\\])*)"/g;
  let m;
  while ((m = re.exec(inner))) out.push(m[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
  return out;
}

function makeMemoryDb(namespace = "plugin_base_test") {
  const documents = [];
  const folders = [];
  let clock = 0;
  const stamp = () => `2026-02-01T00:00:${String(clock++).padStart(2, "0")}.000Z`;

  async function query(sql, params = []) {
    if (sql.includes("public.agents")) return [];

    // --- folders ---
    if (sql.includes(".folders")) {
      if (sql.includes("AS file_count")) {
        // listFolders: each folder + count of documents pointing at it.
        return folders
          .filter((f) => f.company_id === params[0])
          .slice()
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
          .map((f) => ({
            id: f.id,
            slug: f.slug,
            name: f.name,
            updated_at: f.updated_at,
            file_count: documents.filter(
              (d) => d.company_id === f.company_id && d.folder_id === f.id,
            ).length,
          }));
      }
      if (sql.includes("SELECT slug FROM")) {
        return folders.filter((f) => f.company_id === params[0]).map((f) => ({ slug: f.slug }));
      }
      if (sql.includes("SELECT id FROM")) {
        // folderExists (SELECT id FROM ...folders WHERE company_id AND id)
        const found = folders.find((f) => f.company_id === params[0] && f.id === params[1]);
        return found ? [{ id: found.id }] : [];
      }
      // getFolder: full-column single-row select.
      const col = sql.includes("AND id = $2") ? "id" : "slug";
      const found = folders.find((f) => f.company_id === params[0] && f[col] === params[1]);
      return found ? [{ ...found }] : [];
    }

    // --- documents ---
    if (sql.includes("SELECT slug FROM")) {
      return documents.filter((r) => r.company_id === params[0]).map((r) => ({ slug: r.slug }));
    }
    if (sql.includes("ORDER BY updated_at DESC")) {
      let out = documents.filter((r) => r.company_id === params[0]);
      const q = sql.match(/title ILIKE \$(\d+)/);
      if (q) {
        const needle = String(params[Number(q[1]) - 1]).slice(1, -1).toLowerCase();
        out = out.filter(
          (r) =>
            r.title.toLowerCase().includes(needle) ||
            r.slug.toLowerCase().includes(needle) ||
            r.content.toLowerCase().includes(needle),
        );
      }
      const t = sql.match(/tags @> ARRAY\[\$(\d+)\]/);
      if (t) {
        const tag = params[Number(t[1]) - 1];
        out = out.filter((r) => (r.tags || []).includes(tag));
      }
      if (sql.includes("folder_id IS NULL")) {
        out = out.filter((r) => (r.folder_id ?? null) === null);
      } else {
        const f = sql.match(/folder_id = \$(\d+)/);
        if (f) {
          const fid = params[Number(f[1]) - 1];
          out = out.filter((r) => r.folder_id === fid);
        }
      }
      out = out.slice().sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
      const limit = Number((sql.match(/LIMIT (\d+)/) || [])[1] ?? 20);
      return out.slice(0, limit).map((r) => ({
        id: r.id, slug: r.slug, title: r.title, tags: r.tags, folder_id: r.folder_id ?? null, updated_at: r.updated_at,
      }));
    }
    // getFile: full-column single-row select.
    const col = sql.includes("AND id = $2") ? "id" : "slug";
    const found = documents.find((r) => r.company_id === params[0] && r[col] === params[1]);
    return found ? [{ ...found }] : [];
  }

  async function execute(sql, params = []) {
    // --- folders ---
    if (sql.includes("INSERT INTO") && sql.includes(".folders")) {
      const [id, company_id, slug, name, metaJson, actor, now] = params;
      if (folders.some((f) => f.company_id === company_id && f.slug === slug)) {
        throw new Error("duplicate key value violates unique constraint folders_company_slug_uniq");
      }
      folders.push({
        id, company_id, slug, name, metadata: JSON.parse(metaJson),
        created_by_agent_id: actor, updated_by_agent_id: actor, created_at: now, updated_at: now,
      });
      return { rowCount: 1 };
    }
    if (sql.includes("UPDATE") && sql.includes(".folders")) {
      const col = sql.includes("AND id = $2") ? "id" : "slug";
      const row = folders.find((f) => f.company_id === params[0] && f[col] === params[1]);
      if (!row) return { rowCount: 0 };
      applySet(sql, params, row);
      return { rowCount: 1 };
    }
    if (sql.includes("DELETE FROM") && sql.includes(".folders")) {
      const before = folders.length;
      for (let i = folders.length - 1; i >= 0; i--) {
        if (folders[i].company_id === params[0] && folders[i].id === params[1]) folders.splice(i, 1);
      }
      return { rowCount: before - folders.length };
    }

    // --- documents ---
    if (sql.includes("INSERT INTO")) {
      const [id, company_id, slug, title, content, tagsLit, metaJson, actor, now] = params;
      if (documents.some((r) => r.company_id === company_id && r.slug === slug)) {
        throw new Error("duplicate key value violates unique constraint documents_company_slug_uniq");
      }
      documents.push({
        id, company_id, slug, title, content,
        tags: parsePgArray(tagsLit), metadata: JSON.parse(metaJson), folder_id: null,
        created_by_agent_id: actor, updated_by_agent_id: actor, created_at: now, updated_at: now,
      });
      return { rowCount: 1 };
    }
    if (sql.includes("UPDATE") && sql.includes("folder_id = NULL")) {
      // deleteFolder reparent: move every file in the folder back to the root.
      let n = 0;
      for (const r of documents) {
        if (r.company_id === params[0] && r.folder_id === params[1]) { r.folder_id = null; n++; }
      }
      return { rowCount: n };
    }
    if (sql.includes("UPDATE")) {
      const col = sql.includes("AND id = $2") ? "id" : "slug";
      const row = documents.find((r) => r.company_id === params[0] && r[col] === params[1]);
      if (!row) return { rowCount: 0 };
      applySet(sql, params, row);
      return { rowCount: 1 };
    }
    if (sql.includes("DELETE FROM")) {
      const col = sql.includes("AND id = $2") ? "id" : "slug";
      const before = documents.length;
      for (let i = documents.length - 1; i >= 0; i--) {
        if (documents[i].company_id === params[0] && documents[i][col] === params[1]) documents.splice(i, 1);
      }
      return { rowCount: before - documents.length };
    }
    return { rowCount: 0 };
  }

  function applySet(sql, params, row) {
    const setClause = sql.slice(sql.indexOf("SET ") + 4, sql.indexOf(" WHERE"));
    for (const frag of setClause.split(", ")) {
      const eq = frag.indexOf(" = ");
      const name = frag.slice(0, eq).trim();
      const rhs = frag.slice(eq + 3).trim();
      if (rhs.includes("now()")) { row[name] = stamp(); continue; }
      if (rhs === "NULL") { row[name] = null; continue; }
      const idx = Number((rhs.match(/\$(\d+)/) || [])[1]);
      let val = params[idx - 1];
      if (name === "tags") val = parsePgArray(val);
      else if (name === "metadata") val = JSON.parse(val);
      row[name] = val;
    }
  }

  return { namespace, query, execute, _documents: documents, _folders: folders };
}

async function setupWorker() {
  const harness = createTestHarness({ manifest });
  const db = makeMemoryDb(harness.ctx.db.namespace);
  harness.ctx.db.query = db.query;
  harness.ctx.db.execute = db.execute;
  await plugin.definition.setup(harness.ctx);
  return { harness, db };
}

const runCtx = (companyId, agentId = AGENT) => ({
  companyId, agentId, runId: "run-1", projectId: "proj-1",
});

// --- folder CRUD ------------------------------------------------------------

test("create -> list -> rename folder; slug is stable across rename", async () => {
  const { harness } = await setupWorker();

  const created = await harness.executeTool("base_create_folder", { name: "HR Policies" }, runCtx(COMPANY));
  assert.match(created.content, /Created Base folder "HR Policies" \(slug: hr-policies\)/);
  const slug = created.data.folder.slug;
  assert.equal(slug, "hr-policies");

  const listed = await harness.executeTool("base_list_folders", {}, runCtx(COMPANY));
  assert.equal(listed.data.folders.length, 1);
  assert.equal(listed.data.folders[0].slug, "hr-policies");
  assert.equal(listed.data.folders[0].fileCount, 0, "new folder is empty");

  const renamed = await harness.executeTool(
    "base_update_folder",
    { slug, name: "People Ops" },
    runCtx(COMPANY),
  );
  assert.equal(renamed.data.folder.name, "People Ops");
  assert.equal(renamed.data.folder.slug, "hr-policies", "slug stays stable on rename");
});

test("auto-derived folder slugs are de-duplicated per company", async () => {
  const { harness } = await setupWorker();
  const a = await harness.executeTool("base_create_folder", { name: "Notes" }, runCtx(COMPANY));
  const b = await harness.executeTool("base_create_folder", { name: "Notes" }, runCtx(COMPANY));
  assert.equal(a.data.folder.slug, "notes");
  assert.equal(b.data.folder.slug, "notes-2");
});

// --- moving files in/out of folders -----------------------------------------

test("move a file into a folder and filter the file list by folder / unfiled", async () => {
  const { harness } = await setupWorker();
  const folder = await harness.executeTool("base_create_folder", { name: "Onboarding" }, runCtx(COMPANY));
  const folderId = folder.data.folder.id;

  const inFolder = await harness.executeTool("base_create_file", { title: "Checklist" }, runCtx(COMPANY));
  await harness.executeTool("base_create_file", { title: "Loose Note" }, runCtx(COMPANY));

  // move Checklist into the folder
  const moved = await harness.executeTool(
    "base_update_file",
    { slug: inFolder.data.document.slug, patch: { folder_id: folderId } },
    runCtx(COMPANY),
  );
  assert.equal(moved.data.document.folderId, folderId, "file now reports its folder");

  // folder list now shows a file count of 1
  const folders = await harness.executeTool("base_list_folders", {}, runCtx(COMPANY));
  assert.equal(folders.data.folders[0].fileCount, 1);

  // filter by folder id
  const inFolderList = await harness.executeTool("base_list_files", { folderId }, runCtx(COMPANY));
  assert.deepEqual(inFolderList.data.documents.map((d) => d.slug), ["checklist"]);

  // filter by 'unfiled' (root)
  const unfiled = await harness.executeTool("base_list_files", { folderId: "unfiled" }, runCtx(COMPANY));
  assert.deepEqual(unfiled.data.documents.map((d) => d.slug), ["loose-note"]);

  // move it back to the root
  const toRoot = await harness.executeTool(
    "base_update_file",
    { slug: "checklist", patch: { folder_id: null } },
    runCtx(COMPANY),
  );
  assert.equal(toRoot.data.document.folderId, null, "file is back at the root");
  const unfiledNow = await harness.executeTool("base_list_files", { folderId: "unfiled" }, runCtx(COMPANY));
  assert.equal(unfiledNow.data.documents.length, 2, "both files are unfiled again");
});

// --- delete-folder semantics: reparent files, never delete them -------------

test("deleting a folder moves its files back to the root (files are NOT deleted)", async () => {
  const { harness } = await setupWorker();
  const folder = await harness.executeTool("base_create_folder", { name: "Temp" }, runCtx(COMPANY));
  const folderId = folder.data.folder.id;

  const a = await harness.executeTool("base_create_file", { title: "A" }, runCtx(COMPANY));
  const b = await harness.executeTool("base_create_file", { title: "B" }, runCtx(COMPANY));
  await harness.executeTool("base_update_file", { slug: a.data.document.slug, patch: { folder_id: folderId } }, runCtx(COMPANY));
  await harness.executeTool("base_update_file", { slug: b.data.document.slug, patch: { folder_id: folderId } }, runCtx(COMPANY));

  const del = await harness.executeTool("base_delete_folder", { id: folderId }, runCtx(COMPANY));
  assert.equal(del.data.deleted, true);
  assert.equal(del.data.movedFiles, 2, "both files were reparented to the root");
  assert.match(del.content, /moved 2 file\(s\) to the root/);

  // the folder is gone...
  const folders = await harness.executeTool("base_list_folders", {}, runCtx(COMPANY));
  assert.equal(folders.data.folders.length, 0);

  // ...but the files still exist, now at the root.
  const aStill = await harness.executeTool("base_get_file", { slug: "a" }, runCtx(COMPANY));
  assert.ok(aStill.data.document, "file A survived the folder delete");
  assert.equal(aStill.data.document.folderId, null, "file A is now at the root");
  const rootFiles = await harness.executeTool("base_list_files", { folderId: "unfiled" }, runCtx(COMPANY));
  assert.equal(rootFiles.data.documents.length, 2);
});

test("deleting a missing folder is a no-op", async () => {
  const { harness } = await setupWorker();
  const del = await harness.executeTool("base_delete_folder", { slug: "ghost" }, runCtx(COMPANY));
  assert.equal(del.data.deleted, false);
  assert.equal(del.data.movedFiles, 0);
});

// --- company isolation & folder-company validation --------------------------

test("a file cannot be moved into another company's folder (cross-company rejection)", async () => {
  const { harness } = await setupWorker();
  // A folder owned by OTHER_COMPANY.
  const otherFolder = await harness.executeTool("base_create_folder", { name: "Theirs" }, runCtx(OTHER_COMPANY));
  const otherFolderId = otherFolder.data.folder.id;

  // COMPANY-1 has a file and tries to move it into the other company's folder.
  const mine = await harness.executeTool("base_create_file", { title: "Mine" }, runCtx(COMPANY));
  await assert.rejects(
    () =>
      harness.executeTool(
        "base_update_file",
        { slug: mine.data.document.slug, patch: { folder_id: otherFolderId } },
        runCtx(COMPANY),
      ),
    /folder_id does not reference a folder in this company/,
  );

  // The file is untouched (still at the root).
  const still = await harness.executeTool("base_get_file", { slug: "mine" }, runCtx(COMPANY));
  assert.equal(still.data.document.folderId, null);
});

test("folders are isolated per company", async () => {
  const { harness } = await setupWorker();
  await harness.executeTool("base_create_folder", { name: "Secret" }, runCtx(COMPANY));

  const otherList = await harness.executeTool("base_list_folders", {}, runCtx(OTHER_COMPANY));
  assert.equal(otherList.data.folders.length, 0, "other company sees no folders");

  const ownList = await harness.executeTool("base_list_folders", {}, runCtx(COMPANY));
  assert.equal(ownList.data.folders.length, 1);
});

test("renaming / deleting a folder from another company does not touch the owner's folder", async () => {
  const { harness } = await setupWorker();
  const owned = await harness.executeTool("base_create_folder", { name: "Owned", slug: "owned" }, runCtx(COMPANY));

  const upd = await harness.executeTool("base_update_folder", { slug: "owned", name: "Hacked" }, runCtx(OTHER_COMPANY));
  assert.equal(upd.data.folder, null, "no cross-company folder to rename");

  const del = await harness.executeTool("base_delete_folder", { slug: "owned" }, runCtx(OTHER_COMPANY));
  assert.equal(del.data.deleted, false, "no cross-company folder to delete");

  const still = await harness.executeTool("base_list_folders", {}, runCtx(COMPANY));
  assert.equal(still.data.folders.length, 1);
  assert.equal(still.data.folders[0].name, "Owned", "owner's folder is untouched");
  assert.equal(owned.data.folder.slug, "owned");
});

// --- UI data/action bridge parity -------------------------------------------

test("UI create-folder action and folders data handler work end-to-end", async () => {
  const { harness } = await setupWorker();
  const created = await harness.performAction(
    "create-folder",
    { name: "Runbooks" },
    { companyId: COMPANY, actor: { type: "agent", agentId: AGENT } },
  );
  assert.equal(created.slug, "runbooks");

  const list = await harness.getData("folders", { companyId: COMPANY });
  assert.equal(list.folders.length, 1);
  assert.equal(list.folders[0].name, "Runbooks");
});

test("folder UI actions reject a missing company scope", async () => {
  const { harness } = await setupWorker();
  await assert.rejects(
    () => harness.performAction("create-folder", { name: "x" }, {}),
    /companyId is required/,
  );
});
