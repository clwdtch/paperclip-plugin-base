import test from "node:test";
import assert from "node:assert/strict";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import plugin, { BaseService } from "../dist/worker.js";
import manifest from "../dist/manifest.js";

const COMPANY = "company-1";
const OTHER_COMPANY = "company-2";
const AGENT = "agent-ada";

// --- Minimal in-memory Postgres stand-in ------------------------------------
// The default harness `ctx.db` only records SQL and returns []. To exercise the
// full create -> get -> list -> update -> delete flow (and slug uniqueness +
// company isolation) end-to-end, we back `ctx.db` with a tiny store that
// understands exactly the statements BaseService emits.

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
  const rows = [];
  let clock = 0;
  const stamp = () => `2026-01-01T00:00:${String(clock++).padStart(2, "0")}.000Z`;

  async function query(sql, params = []) {
    if (sql.includes("public.agents")) return []; // agent-name resolution: none seeded
    if (sql.includes("SELECT slug FROM")) {
      return rows.filter((r) => r.company_id === params[0]).map((r) => ({ slug: r.slug }));
    }
    if (sql.includes("ORDER BY updated_at DESC")) {
      let out = rows.filter((r) => r.company_id === params[0]);
      for (const p of params.slice(1)) {
        if (typeof p === "string" && /^%.*%$/.test(p)) {
          const needle = p.slice(1, -1).toLowerCase();
          out = out.filter(
            (r) =>
              r.title.toLowerCase().includes(needle) ||
              r.slug.toLowerCase().includes(needle) ||
              r.content.toLowerCase().includes(needle),
          );
        } else {
          out = out.filter((r) => r.tags.includes(p));
        }
      }
      out = out.slice().sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
      const limit = Number((sql.match(/LIMIT (\d+)/) || [])[1] ?? 20);
      return out.slice(0, limit).map((r) => ({
        id: r.id, slug: r.slug, title: r.title, tags: r.tags, updated_at: r.updated_at,
      }));
    }
    // getFile: full-column single-row select.
    const col = sql.includes("AND id = $2") ? "id" : "slug";
    const found = rows.find((r) => r.company_id === params[0] && r[col] === params[1]);
    return found ? [{ ...found }] : [];
  }

  async function execute(sql, params = []) {
    if (sql.includes("INSERT INTO")) {
      const [id, company_id, slug, title, content, tagsLit, metaJson, actor, now] = params;
      if (rows.some((r) => r.company_id === company_id && r.slug === slug)) {
        throw new Error("duplicate key value violates unique constraint documents_company_slug_uniq");
      }
      rows.push({
        id, company_id, slug, title, content,
        tags: parsePgArray(tagsLit), metadata: JSON.parse(metaJson),
        created_by_agent_id: actor, updated_by_agent_id: actor,
        created_at: now, updated_at: now,
      });
      return { rowCount: 1 };
    }
    if (sql.includes("UPDATE")) {
      const col = sql.includes("AND id = $2") ? "id" : "slug";
      const row = rows.find((r) => r.company_id === params[0] && r[col] === params[1]);
      if (!row) return { rowCount: 0 };
      const setClause = sql.slice(sql.indexOf("SET ") + 4, sql.indexOf(" WHERE"));
      for (const frag of setClause.split(", ")) {
        const eq = frag.indexOf(" = ");
        const name = frag.slice(0, eq).trim();
        const rhs = frag.slice(eq + 3).trim();
        if (rhs.includes("now()")) { row[name] = stamp(); continue; }
        const idx = Number((rhs.match(/\$(\d+)/) || [])[1]);
        let val = params[idx - 1];
        if (name === "tags") val = parsePgArray(val);
        else if (name === "metadata") val = JSON.parse(val);
        row[name] = val;
      }
      return { rowCount: 1 };
    }
    if (sql.includes("DELETE FROM")) {
      const col = sql.includes("AND id = $2") ? "id" : "slug";
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].company_id === params[0] && rows[i][col] === params[1]) rows.splice(i, 1);
      }
      return { rowCount: before - rows.length };
    }
    return { rowCount: 0 };
  }

  return { namespace, query, execute, _rows: rows };
}

/** Harness whose ctx.db is backed by the in-memory store (real CRUD). */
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

// --- full CRUD flow via the agent tools -------------------------------------

test("create -> get (by slug) -> list -> update -> delete round-trips", async () => {
  const { harness } = await setupWorker();

  // create
  const created = await harness.executeTool(
    "base_create_file",
    { title: "Onboarding Checklist", content: "# Steps\n1. Do a thing", tags: ["hr", "onboarding"] },
    runCtx(COMPANY),
  );
  assert.match(created.content, /Created Base file "Onboarding Checklist" \(slug: onboarding-checklist\)/);
  const slug = created.data.document.slug;
  assert.equal(slug, "onboarding-checklist");
  assert.equal(created.data.document.createdByAgentId, AGENT);

  // get by slug (the primary "consult" path)
  const got = await harness.executeTool("base_get_file", { slug }, runCtx(COMPANY));
  assert.match(got.content, /# Onboarding Checklist \(slug: onboarding-checklist\)/);
  assert.match(got.content, /1\. Do a thing/);
  assert.equal(got.data.document.title, "Onboarding Checklist");

  // list (plain)
  const listed = await harness.executeTool("base_list_files", {}, runCtx(COMPANY));
  assert.equal(listed.data.documents.length, 1);
  assert.equal(listed.data.documents[0].slug, slug);

  // list (search by content query)
  const search = await harness.executeTool("base_list_files", { query: "Steps" }, runCtx(COMPANY));
  assert.equal(search.data.documents.length, 1, "content is searchable");
  const noHit = await harness.executeTool("base_list_files", { query: "nonexistent" }, runCtx(COMPANY));
  assert.equal(noHit.data.documents.length, 0);

  // list (filter by tag)
  const byTag = await harness.executeTool("base_list_files", { tag: "hr" }, runCtx(COMPANY));
  assert.equal(byTag.data.documents.length, 1);
  const byMissingTag = await harness.executeTool("base_list_files", { tag: "finance" }, runCtx(COMPANY));
  assert.equal(byMissingTag.data.documents.length, 0);

  // update (content + tags); slug stays stable
  const updated = await harness.executeTool(
    "base_update_file",
    { slug, patch: { content: "# Steps\n1. Updated step", tags: ["hr"] } },
    runCtx(COMPANY, "agent-bob"),
  );
  assert.equal(updated.data.document.slug, slug, "slug is stable across updates");
  assert.match(updated.data.document.content, /Updated step/);
  assert.deepEqual(updated.data.document.tags, ["hr"]);
  assert.equal(updated.data.document.updatedByAgentId, "agent-bob", "update stamps the editor");

  // the update is visible on a fresh get
  const reGet = await harness.executeTool("base_get_file", { slug }, runCtx(COMPANY));
  assert.match(reGet.content, /Updated step/);

  // delete
  const deleted = await harness.executeTool("base_delete_file", { slug }, runCtx(COMPANY));
  assert.match(deleted.content, /Deleted Base file/);
  assert.equal(deleted.data.deleted, true);

  const afterDelete = await harness.executeTool("base_get_file", { slug }, runCtx(COMPANY));
  assert.equal(afterDelete.data, null, "file is gone after delete");
});

// --- slug uniqueness --------------------------------------------------------

test("auto-derived slugs are de-duplicated per company", async () => {
  const { harness } = await setupWorker();
  const a = await harness.executeTool("base_create_file", { title: "Team Policy" }, runCtx(COMPANY));
  const b = await harness.executeTool("base_create_file", { title: "Team Policy" }, runCtx(COMPANY));
  const c = await harness.executeTool("base_create_file", { title: "Team Policy" }, runCtx(COMPANY));
  assert.equal(a.data.document.slug, "team-policy");
  assert.equal(b.data.document.slug, "team-policy-2");
  assert.equal(c.data.document.slug, "team-policy-3");
});

test("an explicit slug that collides is rejected", async () => {
  const { harness } = await setupWorker();
  await harness.executeTool("base_create_file", { title: "A", slug: "shared" }, runCtx(COMPANY));
  await assert.rejects(
    () => harness.executeTool("base_create_file", { title: "B", slug: "shared" }, runCtx(COMPANY)),
    /slug "shared" already exists/,
  );
});

test("the same slug is allowed across different companies (uniqueness is per company)", async () => {
  const { harness } = await setupWorker();
  const a = await harness.executeTool("base_create_file", { title: "Guide", slug: "guide" }, runCtx(COMPANY));
  const b = await harness.executeTool("base_create_file", { title: "Guide", slug: "guide" }, runCtx(OTHER_COMPANY));
  assert.equal(a.data.document.slug, "guide");
  assert.equal(b.data.document.slug, "guide");
});

// --- company isolation ------------------------------------------------------

test("a file created in one company is invisible to another", async () => {
  const { harness } = await setupWorker();
  await harness.executeTool("base_create_file", { title: "Secret", content: "hush" }, runCtx(COMPANY));

  const otherList = await harness.executeTool("base_list_files", {}, runCtx(OTHER_COMPANY));
  assert.equal(otherList.data.documents.length, 0, "other company sees nothing");

  const otherGet = await harness.executeTool("base_get_file", { slug: "secret" }, runCtx(OTHER_COMPANY));
  assert.equal(otherGet.data, null, "other company cannot fetch the file by slug");

  // The owning company still sees it.
  const ownList = await harness.executeTool("base_list_files", {}, runCtx(COMPANY));
  assert.equal(ownList.data.documents.length, 1);
});

test("update and delete from another company do not touch the owner's file", async () => {
  const { harness } = await setupWorker();
  await harness.executeTool("base_create_file", { title: "Doc", slug: "doc", content: "orig" }, runCtx(COMPANY));

  const upd = await harness.executeTool(
    "base_update_file",
    { slug: "doc", patch: { content: "hacked" } },
    runCtx(OTHER_COMPANY),
  );
  assert.equal(upd.data.document, null, "no cross-company row to update");

  const del = await harness.executeTool("base_delete_file", { slug: "doc" }, runCtx(OTHER_COMPANY));
  assert.equal(del.data.deleted, false, "no cross-company row to delete");

  const still = await harness.executeTool("base_get_file", { slug: "doc" }, runCtx(COMPANY));
  assert.equal(still.data.document.content, "orig", "owner's file is untouched");
});

// --- validation + scope guards ----------------------------------------------

test("base_create_file rejects a missing title", async () => {
  const { harness } = await setupWorker();
  await assert.rejects(
    () => harness.executeTool("base_create_file", { content: "x" }, runCtx(COMPANY)),
    /title is required/,
  );
});

test("base_get_file requires an identifier", async () => {
  const { harness } = await setupWorker();
  await assert.rejects(
    () => harness.executeTool("base_get_file", {}, runCtx(COMPANY)),
    /slug or id is required/,
  );
});

test("UI action handlers reject a missing company scope", async () => {
  const { harness } = await setupWorker();
  await assert.rejects(
    () => harness.performAction("create-file", { title: "x" }, {}),
    /companyId is required/,
  );
});

// --- data/action bridge parity ----------------------------------------------

test("UI create-file action and documents/document data handlers work end-to-end", async () => {
  const { harness } = await setupWorker();
  const created = await harness.performAction(
    "create-file",
    { title: "Runbook", content: "steps", tags: ["ops"] },
    { companyId: COMPANY, actor: { type: "agent", agentId: AGENT } },
  );
  assert.equal(created.slug, "runbook");

  const list = await harness.getData("documents", { companyId: COMPANY });
  assert.equal(list.documents.length, 1);
  assert.equal(list.documents[0].slug, "runbook");

  const detail = await harness.getData("document", { companyId: COMPANY, slug: "runbook" });
  assert.equal(detail.title, "Runbook");
  assert.equal(detail.content, "steps");
});

// --- managed skill reconcile ------------------------------------------------

test("first Base touch reconciles the 'Using the Base' managed skill", async () => {
  const { harness } = await setupWorker();
  const before = await harness.ctx.skills.managed.get("using-the-base", COMPANY);
  assert.equal(before.skill, null, "skill absent before any Base touch");

  await harness.getData("documents", { companyId: COMPANY });

  const after = await harness.ctx.skills.managed.get("using-the-base", COMPANY);
  assert.ok(after.skill, "managed skill materialized after first Base touch");
  assert.equal(after.skill.name, "Using the Base");
});

// --- SQL shape / namespace guard --------------------------------------------

test("BaseService is exported and uses the db namespace for table names", async () => {
  const calls = [];
  const fakeDb = {
    namespace: "plugin_base_ns",
    query: async (sql, params) => { calls.push({ sql, params }); return []; },
    execute: async () => ({ rowCount: 1 }),
  };
  const service = new BaseService(fakeDb);
  await service.listFiles(COMPANY, {});
  assert.match(calls[0].sql, /FROM plugin_base_ns\.documents/);
  assert.match(calls[0].sql, /WHERE company_id = \$1/);
});
