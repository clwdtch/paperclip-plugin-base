// src/base-core.ts
var DEFAULT_SEARCH_LIMIT = 20;
var MAX_SEARCH_LIMIT = 100;
var MAX_SLUG_LENGTH = 80;
var BaseValidationError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "BaseValidationError";
  }
};
function requireText(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new BaseValidationError(`${field} is required`);
  }
  return value.trim();
}
function optionalText(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}
function normalizeContent(value) {
  if (value == null) return "";
  if (typeof value !== "string") throw new BaseValidationError("content must be a string");
  return value;
}
function normalizeTags(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new BaseValidationError("tags must be an array of strings");
  const out = [];
  for (const tag of value) {
    if (typeof tag !== "string") throw new BaseValidationError("tags must be an array of strings");
    const trimmed = tag.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) out.push(trimmed);
  }
  return out.slice(0, 50);
}
function normalizeMetadata(value) {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new BaseValidationError("metadata must be a JSON object");
  }
  return value;
}
function normalizeFolderId(value) {
  if (value == null) return null;
  if (typeof value !== "string") {
    throw new BaseValidationError("folder_id must be a string or null");
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}
function clampSearchLimit(value) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SEARCH_LIMIT;
  return Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(n)));
}
function slugify(input) {
  return String(input ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/-+/g, "-").slice(0, MAX_SLUG_LENGTH).replace(/-+$/g, "");
}
function deriveUniqueSlug(base, existing) {
  const taken = existing instanceof Set ? existing : new Set(existing);
  const root = base || "document";
  if (!taken.has(root)) return root;
  let n = 2;
  while (taken.has(`${root}-${n}`)) n += 1;
  return `${root}-${n}`;
}
function resolveNewSlug(params, existingSlugs) {
  const taken = existingSlugs instanceof Set ? existingSlugs : new Set(existingSlugs);
  const explicit = optionalText(params.slug);
  if (explicit) {
    const s = slugify(explicit);
    if (!s) throw new BaseValidationError("slug must contain at least one alphanumeric character");
    if (taken.has(s)) throw new BaseValidationError(`slug "${s}" already exists`);
    return s;
  }
  const title = requireText(params.title, "title");
  return deriveUniqueSlug(slugify(title), taken);
}
function normalizeNewDocument(params) {
  return {
    title: requireText(params.title, "title"),
    content: normalizeContent(params.content),
    tags: normalizeTags(params.tags),
    metadata: normalizeMetadata(params.metadata)
  };
}
function normalizeNewFolder(params) {
  return {
    name: requireText(params.name, "name"),
    metadata: normalizeMetadata(params.metadata)
  };
}
function resolveNewFolderSlug(params, existingSlugs) {
  const taken = existingSlugs instanceof Set ? existingSlugs : new Set(existingSlugs);
  const explicit = optionalText(params.slug);
  if (explicit) {
    const s = slugify(explicit);
    if (!s) throw new BaseValidationError("slug must contain at least one alphanumeric character");
    if (taken.has(s)) throw new BaseValidationError(`slug "${s}" already exists`);
    return s;
  }
  const name = requireText(params.name, "name");
  return deriveUniqueSlug(slugify(name) || "folder", taken);
}
var FOLDER_PATCHABLE_COLUMNS = {
  name: (v) => requireText(v, "name"),
  metadata: normalizeMetadata
};
function buildFolderPatch(patch, startIndex) {
  if (patch == null || typeof patch !== "object" || Array.isArray(patch)) {
    throw new BaseValidationError("patch must be an object");
  }
  const assignments = [];
  const values = [];
  let index = startIndex;
  for (const [key, raw] of Object.entries(patch)) {
    const normalize = FOLDER_PATCHABLE_COLUMNS[key];
    if (!normalize) throw new BaseValidationError(`Unknown patch field: ${key}`);
    if (key === "metadata") {
      assignments.push(`${key} = $${index}::jsonb`);
      values.push(JSON.stringify(normalize(raw)));
    } else {
      assignments.push(`${key} = $${index}`);
      values.push(normalize(raw));
    }
    index += 1;
  }
  if (assignments.length === 0) throw new BaseValidationError("patch must set at least one field");
  return { assignments, values };
}
var PATCHABLE_COLUMNS = {
  title: (v) => requireText(v, "title"),
  content: normalizeContent,
  tags: normalizeTags,
  metadata: normalizeMetadata,
  // Move a file into a folder (id) or back to root (null). The worker validates
  // that a non-null folder_id belongs to the same company before applying.
  folder_id: normalizeFolderId
};
function toPgArrayLiteral(values) {
  const escaped = values.map(
    (v) => `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
  );
  return `{${escaped.join(",")}}`;
}
function buildDocumentPatch(patch, startIndex) {
  if (patch == null || typeof patch !== "object" || Array.isArray(patch)) {
    throw new BaseValidationError("patch must be an object");
  }
  const assignments = [];
  const values = [];
  let index = startIndex;
  for (const [key, raw] of Object.entries(patch)) {
    const normalize = PATCHABLE_COLUMNS[key];
    if (!normalize) throw new BaseValidationError(`Unknown patch field: ${key}`);
    if (key === "tags") {
      assignments.push(`${key} = $${index}::text[]`);
      values.push(toPgArrayLiteral(normalize(raw)));
    } else if (key === "metadata") {
      assignments.push(`${key} = $${index}::jsonb`);
      values.push(JSON.stringify(normalize(raw)));
    } else {
      assignments.push(`${key} = $${index}`);
      values.push(normalize(raw));
    }
    index += 1;
  }
  if (assignments.length === 0) throw new BaseValidationError("patch must set at least one field");
  return { assignments, values };
}
function mapDocumentRow(row, agentsById) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    content: row.content ?? "",
    tags: row.tags ?? [],
    metadata: row.metadata ?? {},
    folderId: row.folder_id ?? null,
    createdByAgentId: row.created_by_agent_id,
    createdByAgentName: row.created_by_agent_id ? agentsById?.get(row.created_by_agent_id)?.name ?? null : null,
    updatedByAgentId: row.updated_by_agent_id,
    updatedByAgentName: row.updated_by_agent_id ? agentsById?.get(row.updated_by_agent_id)?.name ?? null : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
function mapDocumentSummaryRow(row) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    tags: row.tags ?? [],
    folderId: row.folder_id ?? null,
    updatedAt: row.updated_at
  };
}
function mapFolderRow(row) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    metadata: row.metadata ?? {},
    createdByAgentId: row.created_by_agent_id,
    updatedByAgentId: row.updated_by_agent_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
function mapFolderSummaryRow(row) {
  const count = Number(row.file_count ?? 0);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    fileCount: Number.isFinite(count) ? count : 0,
    updatedAt: row.updated_at
  };
}
function indexAgents(rows) {
  return new Map(rows.map((row) => [row.id, row]));
}
function buildListPlan(filters) {
  const clauses = [];
  const params = [];
  let index = 2;
  const query = optionalText(filters.query);
  if (query) {
    clauses.push(
      `(title ILIKE $${index} OR slug ILIKE $${index} OR content ILIKE $${index})`
    );
    params.push(`%${query}%`);
    index += 1;
  }
  const tag = optionalText(filters.tag);
  if (tag) {
    clauses.push(`tags @> ARRAY[$${index}]::text[]`);
    params.push(tag);
    index += 1;
  }
  const folder = optionalText(filters.folderId);
  if (folder === "unfiled") {
    clauses.push("folder_id IS NULL");
  } else if (folder) {
    clauses.push(`folder_id = $${index}`);
    params.push(folder);
    index += 1;
  }
  const whereSql = clauses.length > 0 ? ` AND ${clauses.join(" AND ")}` : "";
  return { whereSql, params, limit: clampSearchLimit(filters.limit) };
}
function resolveLookup(by) {
  const id = optionalText(by.id);
  const slug = optionalText(by.slug);
  if (id) return { column: "id", value: id };
  if (slug) return { column: "slug", value: slugify(slug) || slug };
  throw new BaseValidationError("slug or id is required");
}
export {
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
  normalizeMetadata,
  normalizeNewDocument,
  normalizeNewFolder,
  normalizeTags,
  optionalText,
  requireText,
  resolveLookup,
  resolveNewFolderSlug,
  resolveNewSlug,
  slugify,
  toPgArrayLiteral
};
//# sourceMappingURL=base-core.js.map
