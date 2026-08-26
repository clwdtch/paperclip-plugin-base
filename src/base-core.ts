/**
 * base-core — pure, dependency-free logic for the `paperclip.base` plugin.
 *
 * Everything here is a pure function over plain row/record values so it can be
 * unit-tested directly (see `test/base-core.test.mjs`) without a live database,
 * mirroring the `crm`/`chat` plugins' core split. The worker (`worker.ts`) owns
 * all I/O — SQL via `ctx.db`, agent-name resolution via `public.agents` — and
 * delegates validation, mapping, slug derivation, and SQL-fragment building to
 * the functions below.
 */

const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 100;
const MAX_SLUG_LENGTH = 80;

// --- Raw DB row shapes (snake_case, as returned by ctx.db.query) -------------

export interface DocumentRow {
  id: string;
  company_id: string;
  slug: string;
  title: string;
  content: string;
  tags: string[] | null;
  metadata: Record<string, unknown> | null;
  /** null = root / no folder (the default for every pre-folders document). */
  folder_id: string | null;
  created_by_agent_id: string | null;
  updated_by_agent_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Subset of columns selected for the file list (search/browse). */
export interface DocumentSummaryRow {
  id: string;
  slug: string;
  title: string;
  tags: string[] | null;
  /** null = root / no folder — the UI groups files by this. */
  folder_id: string | null;
  updated_at: string;
}

/** Raw folders row (snake_case). */
export interface FolderRow {
  id: string;
  company_id: string;
  slug: string;
  name: string;
  metadata: Record<string, unknown> | null;
  created_by_agent_id: string | null;
  updated_by_agent_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Slim folder projection for the folder list (id, slug, name, file count). */
export interface FolderSummaryRow {
  id: string;
  slug: string;
  name: string;
  file_count: number | string | null;
  updated_at: string;
}

/** Subset of `public.agents` columns the Base surface needs. */
export interface AgentNameRow {
  id: string;
  name: string;
}

// --- DTOs returned to UI + tools (camelCase) ---------------------------------

export interface BaseDocument {
  id: string;
  slug: string;
  title: string;
  content: string;
  tags: string[];
  metadata: Record<string, unknown>;
  /** null = root / no folder. */
  folderId: string | null;
  createdByAgentId: string | null;
  createdByAgentName: string | null;
  updatedByAgentId: string | null;
  updatedByAgentName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BaseDocumentSummary {
  id: string;
  slug: string;
  title: string;
  tags: string[];
  /** null = root / no folder — the UI groups files by this. */
  folderId: string | null;
  updatedAt: string;
}

export interface BaseFolder {
  id: string;
  slug: string;
  name: string;
  metadata: Record<string, unknown>;
  createdByAgentId: string | null;
  updatedByAgentId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Folder list entry with the count of files it contains. */
export interface BaseFolderSummary {
  id: string;
  slug: string;
  name: string;
  fileCount: number;
  updatedAt: string;
}

// --- Validation --------------------------------------------------------------

export class BaseValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseValidationError";
  }
}

/** Trim + require a non-empty string. */
export function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new BaseValidationError(`${field} is required`);
  }
  return value.trim();
}

/** Optional trimmed string -> string | null (empty/absent -> null). */
export function optionalText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Document body. Absent/null -> "". A non-string (e.g. a number/object) is a
 * client bug, so it throws rather than silently coercing. Content is preserved
 * verbatim (markdown) — no trimming, so intentional trailing whitespace/newlines
 * in a document survive a round-trip.
 */
export function normalizeContent(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new BaseValidationError("content must be a string");
  return value;
}

/** Coerce a tags input into a clean string[] (drops empties, de-dupes, caps). */
export function normalizeTags(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new BaseValidationError("tags must be an array of strings");
  const out: string[] = [];
  for (const tag of value) {
    if (typeof tag !== "string") throw new BaseValidationError("tags must be an array of strings");
    const trimmed = tag.trim();
    if (trimmed.length > 0 && !out.includes(trimmed)) out.push(trimmed);
  }
  return out.slice(0, 50);
}

export function normalizeMetadata(value: unknown): Record<string, unknown> {
  if (value == null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new BaseValidationError("metadata must be a JSON object");
  }
  return value as Record<string, unknown>;
}

/**
 * A document folder_id patch value: a folder id string, or null / "" to move the
 * file back to the root (no folder). Anything else is a client bug. The worker
 * separately verifies a non-null id belongs to the SAME company before it lands.
 */
export function normalizeFolderId(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") {
    throw new BaseValidationError("folder_id must be a string or null");
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function clampSearchLimit(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SEARCH_LIMIT;
  return Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(n)));
}

// --- Slug derivation ---------------------------------------------------------

/**
 * Derive a URL/reference-safe slug from arbitrary text: lowercase, non-alnum runs
 * collapsed to single hyphens, trimmed, and length-capped. Returns "" when the
 * input has no usable characters (e.g. only punctuation) — callers substitute a
 * fallback base. The slug is the stable identifier a user cites in an agent
 * instruction ("consulte a Base: <slug>"), so it is intentionally deterministic.
 */
export function slugify(input: unknown): string {
  return String(input ?? "")
    .toLowerCase()
    .normalize("NFKD") // decompose accents so the combining marks can be removed
    .replace(/[̀-ͯ]/g, "") // drop combining diacritical marks (é -> e, not e-)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, "-")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");
}

/**
 * Return `base` if it is free, otherwise the first available `base-2`, `base-3`,
 * ... suffix. `existing` is the set of slugs already used in the company. This
 * guarantees uniqueness for auto-derived slugs (the DB unique index on
 * (company_id, slug) is the ultimate backstop).
 */
export function deriveUniqueSlug(base: string, existing: Iterable<string>): string {
  const taken = existing instanceof Set ? existing : new Set(existing);
  const root = base || "document";
  if (!taken.has(root)) return root;
  let n = 2;
  // Cap the suffix numeral so the slug stays within the column budget.
  while (taken.has(`${root}-${n}`)) n += 1;
  return `${root}-${n}`;
}

/**
 * Resolve the slug for a new document. If the caller supplied an explicit `slug`,
 * it is slugified and must be unique (a collision throws — the user asked for a
 * specific stable identifier, so we do not silently rename it). Otherwise the
 * slug is auto-derived from the `title` and auto-suffixed to guarantee
 * uniqueness. `existingSlugs` is every slug already used in the company.
 */
export function resolveNewSlug(
  params: Record<string, unknown>,
  existingSlugs: Iterable<string>,
): string {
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

// --- Normalized create / update inputs ---------------------------------------

export interface NewDocumentInput {
  title: string;
  content: string;
  tags: string[];
  metadata: Record<string, unknown>;
}

/** Validate and normalize a create-file payload (from a tool or the UI). */
export function normalizeNewDocument(params: Record<string, unknown>): NewDocumentInput {
  return {
    title: requireText(params.title, "title"),
    content: normalizeContent(params.content),
    tags: normalizeTags(params.tags),
    metadata: normalizeMetadata(params.metadata),
  };
}

// --- Folder create / update inputs -------------------------------------------

export interface NewFolderInput {
  name: string;
  metadata: Record<string, unknown>;
}

/** Validate and normalize a create-folder payload (from a tool or the UI). */
export function normalizeNewFolder(params: Record<string, unknown>): NewFolderInput {
  return {
    name: requireText(params.name, "name"),
    metadata: normalizeMetadata(params.metadata),
  };
}

/**
 * Resolve the slug for a new folder — mirrors resolveNewSlug for documents but
 * keyed on `name` instead of `title`. An explicit slug is slugified and must be
 * unique (a collision throws); otherwise it is auto-derived from the name and
 * auto-suffixed. `existingSlugs` is every folder slug already used in the company.
 */
export function resolveNewFolderSlug(
  params: Record<string, unknown>,
  existingSlugs: Iterable<string>,
): string {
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

/** Columns a folder patch may set (rename only; slug is the stable identifier). */
const FOLDER_PATCHABLE_COLUMNS: Record<string, (value: unknown) => unknown> = {
  name: (v) => requireText(v, "name"),
  metadata: normalizeMetadata,
};

/**
 * Build a parameterized SET clause for a folder patch. Same shape/contract as
 * buildDocumentPatch: throws on empty/unknown keys so a malformed rename never
 * silently no-ops. `slug` is intentionally NOT patchable (stable identifier).
 */
export function buildFolderPatch(patch: unknown, startIndex: number): PatchPlan {
  if (patch == null || typeof patch !== "object" || Array.isArray(patch)) {
    throw new BaseValidationError("patch must be an object");
  }
  const assignments: string[] = [];
  const values: unknown[] = [];
  let index = startIndex;
  for (const [key, raw] of Object.entries(patch as Record<string, unknown>)) {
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

/** Columns a document patch may set, mapped to their normalizers. */
const PATCHABLE_COLUMNS: Record<string, (value: unknown) => unknown> = {
  title: (v) => requireText(v, "title"),
  content: normalizeContent,
  tags: normalizeTags,
  metadata: normalizeMetadata,
  // Move a file into a folder (id) or back to root (null). The worker validates
  // that a non-null folder_id belongs to the same company before applying.
  folder_id: normalizeFolderId,
};

export interface PatchPlan {
  /** SQL assignment fragments like `title = $3`, in order. */
  assignments: string[];
  /** Parameter values aligned with the assignments, starting at `startIndex`. */
  values: unknown[];
}

/**
 * Serialize a string[] into a Postgres array literal (e.g. `{"a","b"}`).
 *
 * The plugin host binds a raw JS array parameter by expanding it into a
 * parenthesized value-list (for `IN (...)` clauses), which turns an array-column
 * bind into invalid SQL — `[]` becomes `()` and `["x"]` becomes `($n)`. Passing a
 * literal *string* sidesteps that expansion; callers must cast the placeholder to
 * the target array type (e.g. `$n::text[]`).
 */
export function toPgArrayLiteral(values: readonly string[]): string {
  const escaped = values.map(
    (v) => `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`,
  );
  return `{${escaped.join(",")}}`;
}

/**
 * Build a parameterized SET clause from a validated patch. `startIndex` is the
 * first positional placeholder number to use (the worker passes the next free
 * `$n` after `company_id`/identifier). Throws if the patch is empty or has
 * unknown keys, so a malformed update never silently no-ops. `slug` is
 * intentionally NOT patchable — it is the stable reference identifier.
 */
export function buildDocumentPatch(patch: unknown, startIndex: number): PatchPlan {
  if (patch == null || typeof patch !== "object" || Array.isArray(patch)) {
    throw new BaseValidationError("patch must be an object");
  }
  const assignments: string[] = [];
  const values: unknown[] = [];
  let index = startIndex;
  for (const [key, raw] of Object.entries(patch as Record<string, unknown>)) {
    const normalize = PATCHABLE_COLUMNS[key];
    if (!normalize) throw new BaseValidationError(`Unknown patch field: ${key}`);
    if (key === "tags") {
      // text[] column: cast the placeholder and bind a Postgres array literal so
      // the host does not mis-expand a JS array into a value-list.
      assignments.push(`${key} = $${index}::text[]`);
      values.push(toPgArrayLiteral(normalize(raw) as string[]));
    } else if (key === "metadata") {
      // jsonb column: cast + bind a JSON string so a plain object param binds.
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

// --- Mapping helpers ---------------------------------------------------------

export function mapDocumentRow(
  row: DocumentRow,
  agentsById?: Map<string, AgentNameRow>,
): BaseDocument {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    content: row.content ?? "",
    tags: row.tags ?? [],
    metadata: row.metadata ?? {},
    folderId: row.folder_id ?? null,
    createdByAgentId: row.created_by_agent_id,
    createdByAgentName: row.created_by_agent_id
      ? agentsById?.get(row.created_by_agent_id)?.name ?? null
      : null,
    updatedByAgentId: row.updated_by_agent_id,
    updatedByAgentName: row.updated_by_agent_id
      ? agentsById?.get(row.updated_by_agent_id)?.name ?? null
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapDocumentSummaryRow(row: DocumentSummaryRow): BaseDocumentSummary {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    tags: row.tags ?? [],
    folderId: row.folder_id ?? null,
    updatedAt: row.updated_at,
  };
}

export function mapFolderRow(row: FolderRow): BaseFolder {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    metadata: row.metadata ?? {},
    createdByAgentId: row.created_by_agent_id,
    updatedByAgentId: row.updated_by_agent_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapFolderSummaryRow(row: FolderSummaryRow): BaseFolderSummary {
  // file_count arrives as a bigint-ish string from Postgres count(); coerce.
  const count = Number(row.file_count ?? 0);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    fileCount: Number.isFinite(count) ? count : 0,
    updatedAt: row.updated_at,
  };
}

/** Index agent rows by id for O(1) name lookups when mapping documents. */
export function indexAgents(rows: AgentNameRow[]): Map<string, AgentNameRow> {
  return new Map(rows.map((row) => [row.id, row]));
}

// --- List / search SQL fragment builder --------------------------------------

export interface ListFilters {
  query?: unknown;
  tag?: unknown;
  limit?: unknown;
  /**
   * Optional folder filter. A folder id restricts to that folder; the literal
   * "unfiled" restricts to root files (folder_id IS NULL); absent = no filter.
   */
  folderId?: unknown;
}

export interface ListPlan {
  /** SQL fragment after `WHERE company_id = $1`, e.g. `AND tags @> ...`. May be empty. */
  whereSql: string;
  /** Positional params starting at $2 (company_id is always $1, supplied by the worker). */
  params: unknown[];
  limit: number;
}

/**
 * Build a parameterized WHERE fragment + params for `base_list_files` / the UI
 * file list. company_id is `$1` (added by the worker); these params start at
 * `$2`. The text query matches title/slug/content with ILIKE; `tag` uses array
 * containment.
 */
export function buildListPlan(filters: ListFilters): ListPlan {
  const clauses: string[] = [];
  const params: unknown[] = [];
  let index = 2; // $1 is company_id

  const query = optionalText(filters.query);
  if (query) {
    clauses.push(
      `(title ILIKE $${index} OR slug ILIKE $${index} OR content ILIKE $${index})`,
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

  // Folder filter: "unfiled" -> root files only; a folder id -> that folder.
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

/** Resolve a lookup identifier into a (column, value) pair for a WHERE clause. */
export function resolveLookup(by: { slug?: unknown; id?: unknown }): {
  column: "id" | "slug";
  value: string;
} {
  const id = optionalText(by.id);
  const slug = optionalText(by.slug);
  if (id) return { column: "id", value: id };
  if (slug) return { column: "slug", value: slugify(slug) || slug };
  throw new BaseValidationError("slug or id is required");
}
