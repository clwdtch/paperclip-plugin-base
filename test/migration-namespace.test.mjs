// Regression guard for the plugin-DB namespace contract (mirrors the CRM guard).
//
// The host migration runner (@paperclipai/server, plugin-database.js
// validatePluginMigrationStatement) does NOT set a search_path and rejects
// unqualified object names; it also does no `${namespace}` templating. The plugin
// DB namespace is therefore a literal, derived deterministically from the plugin
// id and identical on every install. This file pins the contract so a future edit
// can't silently reintroduce the host-rejected design or drift the hard-coded
// namespace.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import manifest from "../dist/manifest.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// Mirror of host derivePluginDatabaseNamespace(pluginKey, namespaceSlug).
function deriveNamespace(pluginKey, namespaceSlug) {
  const hash = createHash("sha256").update(pluginKey).digest("hex").slice(0, 10);
  const slug =
    (namespaceSlug ?? pluginKey)
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/_+/g, "_")
      .slice(0, 36) || "plugin";
  return `plugin_${slug}_${hash}`.slice(0, 63);
}

const NS = deriveNamespace(manifest.id, manifest.database?.namespaceSlug);

// Every migration file is held to the same fully-qualified-namespace contract.
const MIGRATIONS = ["0001_init.sql", "0002_folders.sql"];
const sqlByFile = Object.fromEntries(
  MIGRATIONS.map((f) => [f, readFileSync(path.join(root, "migrations", f), "utf8")]),
);

test("derived namespace is the expected deterministic value", () => {
  assert.equal(NS, "plugin_paperclip_base_10764cb44c");
});

for (const file of MIGRATIONS) {
  const sql = sqlByFile[file];

  test(`${file} qualifies every object to the derived namespace`, () => {
    const offenders = [];
    const patterns = [
      /create\s+table\s+(?:if\s+not\s+exists\s+)?([^\s(]+)/gi,
      /create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?\S+\s+on\s+([^\s(]+)/gi,
      /alter\s+table\s+(?:if\s+exists\s+)?([^\s(]+)/gi,
      /references\s+([^\s(]+)\s*\(/gi,
    ];
    for (const re of patterns) {
      for (const m of sql.matchAll(re)) {
        const ref = m[1];
        if (!ref.startsWith(`${NS}.`)) offenders.push(m[0].trim());
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `unqualified object refs would be rejected by the host runner: ${offenders.join(" | ")}`,
    );

    // And no OTHER schema is referenced (only the plugin namespace).
    const schemaRefs = [...sql.matchAll(/\b(plugin_[a-z0-9_]+)\./gi)].map((m) => m[1]);
    for (const s of new Set(schemaRefs)) {
      assert.equal(s, NS, `migration references unexpected schema ${s}`);
    }
    assert.ok(schemaRefs.length > 0, "migration should reference the plugin namespace");
  });

  test(`${file} comments contain no stray single quotes (host keyword scanner mis-parses them)`, () => {
    const commentQuotes = sql
      .split("\n")
      .filter((line) => line.trimStart().startsWith("--"))
      .filter((line) => line.includes("'"));
    assert.deepEqual(
      commentQuotes,
      [],
      `comment lines with single quotes break the host scanner: ${commentQuotes.join(" | ")}`,
    );
  });
}

test("0002_folders.sql adds folders + documents.folder_id, forward-only (no destructive ops)", () => {
  const sql = sqlByFile["0002_folders.sql"];
  assert.match(sql, new RegExp(`create\\s+table\\s+if\\s+not\\s+exists\\s+${NS}\\.folders`, "i"));
  assert.match(sql, new RegExp(`alter\\s+table\\s+${NS}\\.documents\\s+add\\s+column\\s+if\\s+not\\s+exists\\s+folder_id`, "i"));
  // Forward-only: no destructive statements.
  assert.doesNotMatch(sql, /\bdrop\s+(table|column|index)\b/i, "migration must not drop objects");
  assert.doesNotMatch(sql, /\bdelete\s+from\b/i, "migration must not delete rows");
});

test("runtime worker resolves the namespace dynamically (never hard-coded)", () => {
  const worker = readFileSync(path.join(root, "src", "worker.ts"), "utf8");
  assert.ok(!worker.includes("10764cb44c"), "worker.ts must not hard-code the namespace hash");
  assert.ok(worker.includes("ctx.db.namespace"), "worker.ts must resolve the namespace via ctx.db.namespace");
});
