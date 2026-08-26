import test from "node:test";
import assert from "node:assert/strict";
import manifest from "../dist/manifest.js";
import {
  BaseValidationError,
  buildDocumentPatch,
  buildFolderPatch,
  buildListPlan,
  clampSearchLimit,
  deriveUniqueSlug,
  indexAgents,
  mapDocumentRow,
  mapDocumentSummaryRow,
  mapFolderRow,
  mapFolderSummaryRow,
  normalizeContent,
  normalizeFolderId,
  normalizeNewDocument,
  normalizeNewFolder,
  normalizeTags,
  resolveLookup,
  resolveNewFolderSlug,
  resolveNewSlug,
  slugify,
  toPgArrayLiteral,
} from "../dist/base-core.js";

// --- manifest ---------------------------------------------------------------

test("manifest declares the Base capabilities, namespace tables, tools, skill, and slots", () => {
  for (const cap of [
    "database.namespace.migrate",
    "database.namespace.read",
    "database.namespace.write",
    "agents.read",
    "agent.tools.register",
    "skills.managed",
    "ui.page.register",
    "ui.sidebar.register",
  ]) {
    assert.ok(manifest.capabilities.includes(cap), `missing capability ${cap}`);
  }
  assert.equal(manifest.id, "paperclip.base");
  for (const cat of manifest.categories) {
    assert.ok(["connector", "workspace", "automation", "ui"].includes(cat), `invalid category ${cat}`);
  }
  const toolNames = manifest.tools.map((t) => t.name).sort();
  assert.deepEqual(toolNames, [
    "base_create_file",
    "base_create_folder",
    "base_delete_file",
    "base_delete_folder",
    "base_get_file",
    "base_list_files",
    "base_list_folders",
    "base_update_file",
    "base_update_folder",
  ]);
  assert.equal(manifest.skills[0].skillKey, "using-the-base");
  const exportNames = manifest.ui.slots.map((s) => s.exportName).sort();
  assert.deepEqual(exportNames, ["BasePage", "BaseSidebar"]);
});

// --- slugify / uniqueness ----------------------------------------------------

test("slugify lowercases, hyphenates, strips accents, and trims", () => {
  assert.equal(slugify("Onboarding Checklist"), "onboarding-checklist");
  assert.equal(slugify("  Política de Reembolso!  "), "politica-de-reembolso");
  assert.equal(slugify("a---b__c"), "a-b-c");
  assert.equal(slugify("***"), "", "punctuation-only input yields an empty base");
});

test("deriveUniqueSlug auto-suffixes on collision", () => {
  assert.equal(deriveUniqueSlug("guide", []), "guide");
  assert.equal(deriveUniqueSlug("guide", ["guide"]), "guide-2");
  assert.equal(deriveUniqueSlug("guide", ["guide", "guide-2"]), "guide-3");
  assert.equal(deriveUniqueSlug("", ["document"]), "document-2", "empty base falls back to 'document'");
});

test("resolveNewSlug derives from title and auto-dedupes", () => {
  assert.equal(resolveNewSlug({ title: "My Doc" }, []), "my-doc");
  assert.equal(resolveNewSlug({ title: "My Doc" }, ["my-doc"]), "my-doc-2");
});

test("resolveNewSlug honors an explicit slug but rejects a collision", () => {
  assert.equal(resolveNewSlug({ title: "X", slug: "Custom Slug" }, []), "custom-slug");
  assert.throws(
    () => resolveNewSlug({ title: "X", slug: "taken" }, ["taken"]),
    /slug "taken" already exists/,
  );
  assert.throws(
    () => resolveNewSlug({ title: "X", slug: "***" }, []),
    /slug must contain at least one alphanumeric character/,
  );
});

// --- validation --------------------------------------------------------------

test("normalizeNewDocument requires a title and defaults content/tags/metadata", () => {
  const input = normalizeNewDocument({ title: "  Hi  " });
  assert.equal(input.title, "Hi");
  assert.equal(input.content, "");
  assert.deepEqual(input.tags, []);
  assert.deepEqual(input.metadata, {});
  assert.throws(() => normalizeNewDocument({}), /title is required/);
});

test("normalizeContent preserves markdown verbatim and rejects non-strings", () => {
  assert.equal(normalizeContent("# Title\n\nbody  "), "# Title\n\nbody  ");
  assert.equal(normalizeContent(null), "");
  assert.throws(() => normalizeContent(42), /content must be a string/);
});

test("normalizeTags dedupes, trims, and drops empties", () => {
  assert.deepEqual(normalizeTags([" a ", "a", "", "b"]), ["a", "b"]);
  assert.throws(() => normalizeTags("nope"), /tags must be an array/);
});

test("clampSearchLimit clamps to [1,100] with a default of 20", () => {
  assert.equal(clampSearchLimit(undefined), 20);
  assert.equal(clampSearchLimit(0), 1);
  assert.equal(clampSearchLimit(500), 100);
  assert.equal(clampSearchLimit(7), 7);
});

// --- patch builder -----------------------------------------------------------

test("buildDocumentPatch builds a SET clause for provided fields and casts tags/metadata", () => {
  const plan = buildDocumentPatch({ title: "New", content: "body", tags: ["x"], metadata: { a: 1 } }, 3);
  assert.deepEqual(plan.assignments, [
    "title = $3",
    "content = $4",
    "tags = $5::text[]",
    "metadata = $6::jsonb",
  ]);
  assert.deepEqual(plan.values, ["New", "body", '{"x"}', '{"a":1}']);
});

test("buildDocumentPatch rejects empty, unknown, and slug patches", () => {
  assert.throws(() => buildDocumentPatch({}, 3), /at least one field/);
  assert.throws(() => buildDocumentPatch({ bogus: 1 }, 3), /Unknown patch field: bogus/);
  // slug is intentionally not patchable (stable identifier).
  assert.throws(() => buildDocumentPatch({ slug: "new" }, 3), /Unknown patch field: slug/);
});

test("buildDocumentPatch supports folder_id (move) and null (move to root)", () => {
  const into = buildDocumentPatch({ folder_id: "fold-1" }, 3);
  assert.deepEqual(into.assignments, ["folder_id = $3"]);
  assert.deepEqual(into.values, ["fold-1"]);
  const toRoot = buildDocumentPatch({ folder_id: null }, 3);
  assert.deepEqual(toRoot.assignments, ["folder_id = $3"]);
  assert.deepEqual(toRoot.values, [null], "null moves the file back to the root");
});

// --- list plan ---------------------------------------------------------------

test("buildListPlan builds ILIKE + tag containment fragments from $2", () => {
  const plan = buildListPlan({ query: "policy", tag: "hr", limit: 5 });
  assert.equal(
    plan.whereSql,
    " AND (title ILIKE $2 OR slug ILIKE $2 OR content ILIKE $2) AND tags @> ARRAY[$3]::text[]",
  );
  assert.deepEqual(plan.params, ["%policy%", "hr"]);
  assert.equal(plan.limit, 5);
});

test("buildListPlan with no filters produces an empty WHERE fragment", () => {
  const plan = buildListPlan({});
  assert.equal(plan.whereSql, "");
  assert.deepEqual(plan.params, []);
  assert.equal(plan.limit, 20);
});

test("buildListPlan folderId filters by folder id or 'unfiled' (root)", () => {
  const byFolder = buildListPlan({ folderId: "fold-1" });
  assert.equal(byFolder.whereSql, " AND folder_id = $2");
  assert.deepEqual(byFolder.params, ["fold-1"]);

  const unfiled = buildListPlan({ folderId: "unfiled" });
  assert.equal(unfiled.whereSql, " AND folder_id IS NULL");
  assert.deepEqual(unfiled.params, [], "the IS NULL branch binds no param");

  // Combines with a query, keeping placeholder numbering correct.
  const combined = buildListPlan({ query: "x", folderId: "fold-9" });
  assert.equal(
    combined.whereSql,
    " AND (title ILIKE $2 OR slug ILIKE $2 OR content ILIKE $2) AND folder_id = $3",
  );
  assert.deepEqual(combined.params, ["%x%", "fold-9"]);
});

// --- lookup resolution -------------------------------------------------------

test("resolveLookup prefers id, else slugifies the slug, else throws", () => {
  assert.deepEqual(resolveLookup({ id: "abc" }), { column: "id", value: "abc" });
  assert.deepEqual(resolveLookup({ slug: "My Slug" }), { column: "slug", value: "my-slug" });
  assert.deepEqual(resolveLookup({ id: "abc", slug: "s" }), { column: "id", value: "abc" }, "id wins");
  assert.throws(() => resolveLookup({}), /slug or id is required/);
});

// --- mapping -----------------------------------------------------------------

test("mapDocumentRow resolves agent names and defaults null arrays/objects", () => {
  const agents = indexAgents([{ id: "ag1", name: "Ada" }]);
  const dto = mapDocumentRow(
    {
      id: "d1", company_id: "c1", slug: "s", title: "T", content: "body",
      tags: null, metadata: null, folder_id: "fold-1",
      created_by_agent_id: "ag1", updated_by_agent_id: "ag1",
      created_at: "t0", updated_at: "t1",
    },
    agents,
  );
  assert.deepEqual(dto.tags, []);
  assert.deepEqual(dto.metadata, {});
  assert.equal(dto.folderId, "fold-1");
  assert.equal(dto.createdByAgentName, "Ada");
  assert.equal(dto.updatedByAgentName, "Ada");
});

test("mapDocumentRow defaults a missing folder_id to null (root)", () => {
  const dto = mapDocumentRow({
    id: "d1", company_id: "c1", slug: "s", title: "T", content: "",
    tags: null, metadata: null, folder_id: null,
    created_by_agent_id: null, updated_by_agent_id: null,
    created_at: "t0", updated_at: "t1",
  });
  assert.equal(dto.folderId, null);
});

test("mapDocumentSummaryRow projects the list columns incl. folderId", () => {
  const s = mapDocumentSummaryRow({ id: "d1", slug: "s", title: "T", tags: ["x"], folder_id: "f1", updated_at: "t1" });
  assert.deepEqual(s, { id: "d1", slug: "s", title: "T", tags: ["x"], folderId: "f1", updatedAt: "t1" });
});

// --- folders ----------------------------------------------------------------

test("normalizeFolderId accepts a string or null and rejects non-strings", () => {
  assert.equal(normalizeFolderId("fold-1"), "fold-1");
  assert.equal(normalizeFolderId("  fold-2  "), "fold-2");
  assert.equal(normalizeFolderId(null), null, "null moves the file to root");
  assert.equal(normalizeFolderId(""), null, "empty string is treated as root");
  assert.throws(() => normalizeFolderId(42), /folder_id must be a string or null/);
});

test("normalizeNewFolder requires a name and defaults metadata", () => {
  const input = normalizeNewFolder({ name: "  Policies  " });
  assert.equal(input.name, "Policies");
  assert.deepEqual(input.metadata, {});
  assert.throws(() => normalizeNewFolder({}), /name is required/);
});

test("resolveNewFolderSlug derives from name, dedupes, and honors explicit slug", () => {
  assert.equal(resolveNewFolderSlug({ name: "HR Policies" }, []), "hr-policies");
  assert.equal(resolveNewFolderSlug({ name: "HR Policies" }, ["hr-policies"]), "hr-policies-2");
  assert.equal(resolveNewFolderSlug({ name: "X", slug: "Custom" }, []), "custom");
  assert.throws(
    () => resolveNewFolderSlug({ name: "X", slug: "taken" }, ["taken"]),
    /slug "taken" already exists/,
  );
});

test("buildFolderPatch sets name (and casts metadata) and rejects bad patches", () => {
  const plan = buildFolderPatch({ name: "Renamed" }, 3);
  assert.deepEqual(plan.assignments, ["name = $3"]);
  assert.deepEqual(plan.values, ["Renamed"]);
  const meta = buildFolderPatch({ metadata: { a: 1 } }, 3);
  assert.deepEqual(meta.assignments, ["metadata = $3::jsonb"]);
  assert.deepEqual(meta.values, ['{"a":1}']);
  assert.throws(() => buildFolderPatch({}, 3), /at least one field/);
  assert.throws(() => buildFolderPatch({ slug: "x" }, 3), /Unknown patch field: slug/);
});

test("mapFolderRow and mapFolderSummaryRow map snake->camel and coerce file_count", () => {
  const f = mapFolderRow({
    id: "f1", company_id: "c1", slug: "hr", name: "HR", metadata: null,
    created_by_agent_id: null, updated_by_agent_id: null, created_at: "t0", updated_at: "t1",
  });
  assert.equal(f.slug, "hr");
  assert.equal(f.name, "HR");
  assert.deepEqual(f.metadata, {});
  const s = mapFolderSummaryRow({ id: "f1", slug: "hr", name: "HR", file_count: "3", updated_at: "t1" });
  assert.deepEqual(s, { id: "f1", slug: "hr", name: "HR", fileCount: 3, updatedAt: "t1" });
  const empty = mapFolderSummaryRow({ id: "f1", slug: "hr", name: "HR", file_count: null, updated_at: "t1" });
  assert.equal(empty.fileCount, 0);
});

test("toPgArrayLiteral escapes and wraps values", () => {
  assert.equal(toPgArrayLiteral([]), "{}");
  assert.equal(toPgArrayLiteral(["a", "b"]), '{"a","b"}');
  assert.equal(toPgArrayLiteral(['a"b']), '{"a\\"b"}');
});

test("BaseValidationError carries its name", () => {
  const err = new BaseValidationError("x");
  assert.equal(err.name, "BaseValidationError");
});
