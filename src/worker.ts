import { randomUUID } from "node:crypto";
import {
  definePlugin,
  runWorker,
  type PluginContext,
  type PluginDatabaseClient,
} from "@paperclipai/plugin-sdk";
import {
  BaseValidationError,
  buildDocumentPatch,
  buildFolderPatch,
  buildListPlan,
  indexAgents,
  mapDocumentRow,
  mapDocumentSummaryRow,
  mapFolderRow,
  mapFolderSummaryRow,
  normalizeNewDocument,
  normalizeNewFolder,
  resolveLookup,
  resolveNewFolderSlug,
  resolveNewSlug,
  toPgArrayLiteral,
  type AgentNameRow,
  type BaseDocument,
  type BaseDocumentSummary,
  type BaseFolder,
  type BaseFolderSummary,
  type DocumentRow,
  type DocumentSummaryRow,
  type FolderRow,
  type FolderSummaryRow,
} from "./base-core.js";

/** Columns selected for a full document row, kept in one place so reads stay aligned. */
const DOCUMENT_COLUMNS =
  "id, company_id, slug, title, content, tags, metadata, folder_id, " +
  "created_by_agent_id, updated_by_agent_id, created_at, updated_at";
/** Slim projection for the file list (search/browse). */
const SUMMARY_COLUMNS = "id, slug, title, tags, folder_id, updated_at";
/** Columns selected for a full folder row. */
const FOLDER_COLUMNS =
  "id, company_id, slug, name, metadata, " +
  "created_by_agent_id, updated_by_agent_id, created_at, updated_at";

function nowIso(): string {
  return new Date().toISOString();
}

function requireCompanyId(companyId: unknown): string {
  if (typeof companyId !== "string" || companyId.length === 0) {
    throw new BaseValidationError("companyId is required");
  }
  return companyId;
}

/**
 * All Base data access + orchestration. Every method is company-scoped: the
 * caller passes the host-authorized `companyId` and every SQL statement filters
 * by it, so one company can never read or mutate another's Base. SQL lives in the
 * plugin namespace (`ns.documents`); validation/mapping/slugging is delegated to
 * base-core.
 */
export class BaseService {
  private readonly ns: string;

  constructor(private readonly db: PluginDatabaseClient) {
    this.ns = db.namespace;
  }

  // --- Agent-name resolution (whitelisted public.agents) ---------------------

  private async resolveAgents(
    companyId: string,
    ids: Array<string | null>,
  ): Promise<Map<string, AgentNameRow>> {
    const unique = [...new Set(ids.filter((id): id is string => !!id))];
    if (unique.length === 0) return new Map();
    const rows = await this.db.query<AgentNameRow>(
      "SELECT id, name FROM public.agents WHERE company_id = $1 AND id = ANY($2::uuid[])",
      [companyId, toPgArrayLiteral(unique)],
    );
    return indexAgents(rows);
  }

  // --- Reads -----------------------------------------------------------------

  async listFiles(
    companyId: string,
    filters: Record<string, unknown>,
  ): Promise<BaseDocumentSummary[]> {
    const plan = buildListPlan(filters);
    const rows = await this.db.query<DocumentSummaryRow>(
      `SELECT ${SUMMARY_COLUMNS} FROM ${this.ns}.documents ` +
        `WHERE company_id = $1${plan.whereSql} ` +
        `ORDER BY updated_at DESC LIMIT ${plan.limit}`,
      [companyId, ...plan.params],
    );
    return rows.map(mapDocumentSummaryRow);
  }

  async getFile(
    companyId: string,
    by: { slug?: unknown; id?: unknown },
  ): Promise<BaseDocument | null> {
    const lookup = resolveLookup(by);
    const rows = await this.db.query<DocumentRow>(
      `SELECT ${DOCUMENT_COLUMNS} FROM ${this.ns}.documents ` +
        `WHERE company_id = $1 AND ${lookup.column} = $2 LIMIT 1`,
      [companyId, lookup.value],
    );
    const row = rows[0];
    if (!row) return null;
    const agents = await this.resolveAgents(companyId, [
      row.created_by_agent_id,
      row.updated_by_agent_id,
    ]);
    return mapDocumentRow(row, agents);
  }

  private async existingSlugs(companyId: string): Promise<Set<string>> {
    const rows = await this.db.query<{ slug: string }>(
      `SELECT slug FROM ${this.ns}.documents WHERE company_id = $1`,
      [companyId],
    );
    return new Set(rows.map((r) => r.slug));
  }

  // --- Writes ----------------------------------------------------------------

  async createFile(
    companyId: string,
    params: Record<string, unknown>,
    actorAgentId: string | null,
  ): Promise<BaseDocument> {
    const input = normalizeNewDocument(params);
    // resolveNewSlug validates the explicit slug / derives one from the title,
    // reusing the set of slugs already in this company for uniqueness.
    const slug = resolveNewSlug(params, await this.existingSlugs(companyId));
    const id = randomUUID();
    const now = nowIso();
    await this.db.execute(
      `INSERT INTO ${this.ns}.documents ` +
        "(id, company_id, slug, title, content, tags, metadata, " +
        "created_by_agent_id, updated_by_agent_id, created_at, updated_at) " +
        "VALUES ($1, $2, $3, $4, $5, $6::text[], $7::jsonb, $8, $8, $9, $9)",
      [
        id,
        companyId,
        slug,
        input.title,
        input.content,
        toPgArrayLiteral(input.tags),
        JSON.stringify(input.metadata),
        actorAgentId,
        now,
      ],
    );
    // Build the DTO locally — INSERT returns only a row count, and we know every
    // value we just wrote.
    return mapDocumentRow(
      {
        id,
        company_id: companyId,
        slug,
        title: input.title,
        content: input.content,
        tags: input.tags,
        metadata: input.metadata,
        folder_id: null,
        created_by_agent_id: actorAgentId,
        updated_by_agent_id: actorAgentId,
        created_at: now,
        updated_at: now,
      },
      actorAgentId ? new Map([[actorAgentId, { id: actorAgentId, name: "" }]]) : undefined,
    );
  }

  async updateFile(
    companyId: string,
    by: { slug?: unknown; id?: unknown },
    patch: unknown,
    actorAgentId: string | null,
  ): Promise<BaseDocument | null> {
    const lookup = resolveLookup(by);
    // If the patch moves the file into a folder, that folder must belong to the
    // SAME company — otherwise a client could reparent a file into a folder it
    // does not own (or one that does not exist). A null/absent folder_id (move to
    // root) needs no check. Every folder read is itself company-scoped.
    if (patch && typeof patch === "object" && !Array.isArray(patch) && "folder_id" in patch) {
      const targetFolderId = (patch as Record<string, unknown>).folder_id;
      if (targetFolderId != null && String(targetFolderId).trim().length > 0) {
        const exists = await this.folderExists(companyId, String(targetFolderId).trim());
        if (!exists) {
          throw new BaseValidationError("folder_id does not reference a folder in this company");
        }
      }
    }
    // $1 = company_id, $2 = identifier, patch params start at $3.
    const plan = buildDocumentPatch(patch, 3);
    const stampIndex = 3 + plan.assignments.length;
    await this.db.execute(
      `UPDATE ${this.ns}.documents ` +
        `SET ${plan.assignments.join(", ")}, updated_by_agent_id = $${stampIndex}, updated_at = now() ` +
        `WHERE company_id = $1 AND ${lookup.column} = $2`,
      [companyId, lookup.value, ...plan.values, actorAgentId],
    );
    // Re-read by the resolved id/slug so the returned DTO reflects stored state.
    return this.getFile(companyId, by);
  }

  async deleteFile(
    companyId: string,
    by: { slug?: unknown; id?: unknown },
  ): Promise<{ deleted: boolean; slug: string }> {
    const lookup = resolveLookup(by);
    const result = await this.db.execute(
      `DELETE FROM ${this.ns}.documents WHERE company_id = $1 AND ${lookup.column} = $2`,
      [companyId, lookup.value],
    );
    const count = (result as { rowCount?: number } | null)?.rowCount ?? 0;
    return { deleted: count > 0, slug: lookup.value };
  }

  // --- Folders ---------------------------------------------------------------

  private async existingFolderSlugs(companyId: string): Promise<Set<string>> {
    const rows = await this.db.query<{ slug: string }>(
      `SELECT slug FROM ${this.ns}.folders WHERE company_id = $1`,
      [companyId],
    );
    return new Set(rows.map((r) => r.slug));
  }

  /** True iff `folderId` names a folder in this company (company-scoped read). */
  private async folderExists(companyId: string, folderId: string): Promise<boolean> {
    const rows = await this.db.query<{ id: string }>(
      `SELECT id FROM ${this.ns}.folders WHERE company_id = $1 AND id = $2 LIMIT 1`,
      [companyId, folderId],
    );
    return rows.length > 0;
  }

  async listFolders(companyId: string): Promise<BaseFolderSummary[]> {
    // file_count is a correlated subquery so each folder carries how many files
    // it holds; the subquery is company-scoped through f.company_id.
    const rows = await this.db.query<FolderSummaryRow>(
      `SELECT f.id, f.slug, f.name, f.updated_at, ` +
        `(SELECT count(*) FROM ${this.ns}.documents d ` +
        `WHERE d.company_id = f.company_id AND d.folder_id = f.id) AS file_count ` +
        `FROM ${this.ns}.folders f WHERE f.company_id = $1 ORDER BY f.name ASC`,
      [companyId],
    );
    return rows.map(mapFolderSummaryRow);
  }

  async getFolder(
    companyId: string,
    by: { slug?: unknown; id?: unknown },
  ): Promise<BaseFolder | null> {
    const lookup = resolveLookup(by);
    const rows = await this.db.query<FolderRow>(
      `SELECT ${FOLDER_COLUMNS} FROM ${this.ns}.folders ` +
        `WHERE company_id = $1 AND ${lookup.column} = $2 LIMIT 1`,
      [companyId, lookup.value],
    );
    return rows[0] ? mapFolderRow(rows[0]) : null;
  }

  async createFolder(
    companyId: string,
    params: Record<string, unknown>,
    actorAgentId: string | null,
  ): Promise<BaseFolder> {
    const input = normalizeNewFolder(params);
    const slug = resolveNewFolderSlug(params, await this.existingFolderSlugs(companyId));
    const id = randomUUID();
    const now = nowIso();
    await this.db.execute(
      `INSERT INTO ${this.ns}.folders ` +
        "(id, company_id, slug, name, metadata, " +
        "created_by_agent_id, updated_by_agent_id, created_at, updated_at) " +
        "VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6, $7, $7)",
      [id, companyId, slug, input.name, JSON.stringify(input.metadata), actorAgentId, now],
    );
    return mapFolderRow({
      id,
      company_id: companyId,
      slug,
      name: input.name,
      metadata: input.metadata,
      created_by_agent_id: actorAgentId,
      updated_by_agent_id: actorAgentId,
      created_at: now,
      updated_at: now,
    });
  }

  async updateFolder(
    companyId: string,
    by: { slug?: unknown; id?: unknown },
    patch: unknown,
    actorAgentId: string | null,
  ): Promise<BaseFolder | null> {
    const lookup = resolveLookup(by);
    // $1 = company_id, $2 = identifier, patch params start at $3.
    const plan = buildFolderPatch(patch, 3);
    const stampIndex = 3 + plan.assignments.length;
    await this.db.execute(
      `UPDATE ${this.ns}.folders ` +
        `SET ${plan.assignments.join(", ")}, updated_by_agent_id = $${stampIndex}, updated_at = now() ` +
        `WHERE company_id = $1 AND ${lookup.column} = $2`,
      [companyId, lookup.value, ...plan.values, actorAgentId],
    );
    return this.getFolder(companyId, by);
  }

  /**
   * Delete a folder. SEMANTICS: files are never deleted — every document in the
   * folder is first reparented to the root (folder_id = NULL), then the folder
   * row is removed. Returns how many files were moved out. Both statements are
   * company-scoped, so a folder in another company is untouchable.
   */
  async deleteFolder(
    companyId: string,
    by: { slug?: unknown; id?: unknown },
  ): Promise<{ deleted: boolean; slug: string; movedFiles: number }> {
    const folder = await this.getFolder(companyId, by);
    if (!folder) {
      const lookup = resolveLookup(by);
      return { deleted: false, slug: lookup.value, movedFiles: 0 };
    }
    const reparent = await this.db.execute(
      `UPDATE ${this.ns}.documents SET folder_id = NULL ` +
        `WHERE company_id = $1 AND folder_id = $2`,
      [companyId, folder.id],
    );
    const movedFiles = (reparent as { rowCount?: number } | null)?.rowCount ?? 0;
    await this.db.execute(
      `DELETE FROM ${this.ns}.folders WHERE company_id = $1 AND id = $2`,
      [companyId, folder.id],
    );
    return { deleted: true, slug: folder.slug, movedFiles };
  }
}

/** Short, agent-friendly summary line for a tool's `content` field. */
function fileSummary(d: { slug: string; title: string; tags: string[] }): string {
  const tags = d.tags.length ? ` [${d.tags.join(", ")}]` : "";
  return `${d.title} (slug: ${d.slug})${tags}`;
}

/** Short, agent-friendly summary line for a folder. */
function folderSummary(f: { slug: string; name: string; fileCount: number }): string {
  return `${f.name} (slug: ${f.slug}, ${f.fileCount} file${f.fileCount === 1 ? "" : "s"})`;
}

export const plugin = definePlugin({
  async setup(ctx: PluginContext) {
    const service = new BaseService(ctx.db);

    // --- Managed skill materialization ---------------------------------------
    // Base ships a "Using the Base" managed skill (see manifest.skills). Managed
    // skills are worker-driven: the host writes the company_skills row only when
    // the worker calls skills.managed.reconcile for a specific company. setup(ctx)
    // has no company scope, so we reconcile lazily on first touch — every
    // data/action/tool entry point carries an authorized companyId. An in-memory
    // guard keeps this to at most one reconcile RPC per company per worker
    // lifetime, and it is best-effort: a reconcile failure is logged but never
    // blocks the Base operation the caller actually requested.
    const BASE_SKILL_KEY = "using-the-base";
    const reconciledSkillCompanies = new Set<string>();
    async function ensureBaseSkill(companyId: string): Promise<void> {
      if (!companyId || reconciledSkillCompanies.has(companyId)) return;
      reconciledSkillCompanies.add(companyId);
      try {
        const resolution = await ctx.skills.managed.reconcile(BASE_SKILL_KEY, companyId);
        ctx.logger.info("Base managed skill reconciled", {
          companyId,
          skillKey: BASE_SKILL_KEY,
          status: resolution.status,
          skillId: resolution.skillId,
        });
      } catch (err) {
        reconciledSkillCompanies.delete(companyId);
        ctx.logger.error("Base managed skill reconcile failed", {
          companyId,
          skillKey: BASE_SKILL_KEY,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // --- UI data handlers (usePluginData) ------------------------------------
    ctx.data.register("documents", async (params) => {
      const companyId = requireCompanyId(params?.companyId);
      await ensureBaseSkill(companyId);
      return { documents: await service.listFiles(companyId, params ?? {}) };
    });

    ctx.data.register("document", async (params) => {
      const companyId = requireCompanyId(params?.companyId);
      await ensureBaseSkill(companyId);
      return service.getFile(companyId, { slug: params?.slug, id: params?.id });
    });

    ctx.data.register("folders", async (params) => {
      const companyId = requireCompanyId(params?.companyId);
      await ensureBaseSkill(companyId);
      return { folders: await service.listFolders(companyId) };
    });

    // --- UI action handlers (usePluginAction) --------------------------------
    ctx.actions.register("create-file", async (params, context) => {
      const companyId = requireCompanyId(params?.companyId);
      await ensureBaseSkill(companyId);
      return service.createFile(companyId, params ?? {}, context.actor?.agentId ?? null);
    });

    ctx.actions.register("update-file", async (params, context) => {
      const companyId = requireCompanyId(params?.companyId);
      await ensureBaseSkill(companyId);
      return service.updateFile(
        companyId,
        { slug: params?.slug, id: params?.id },
        params?.patch,
        context.actor?.agentId ?? null,
      );
    });

    ctx.actions.register("delete-file", async (params) => {
      const companyId = requireCompanyId(params?.companyId);
      await ensureBaseSkill(companyId);
      return service.deleteFile(companyId, { slug: params?.slug, id: params?.id });
    });

    // --- Folder UI actions ---------------------------------------------------
    ctx.actions.register("create-folder", async (params, context) => {
      const companyId = requireCompanyId(params?.companyId);
      await ensureBaseSkill(companyId);
      return service.createFolder(companyId, params ?? {}, context.actor?.agentId ?? null);
    });

    ctx.actions.register("update-folder", async (params, context) => {
      const companyId = requireCompanyId(params?.companyId);
      await ensureBaseSkill(companyId);
      return service.updateFolder(
        companyId,
        { slug: params?.slug, id: params?.id },
        params?.patch,
        context.actor?.agentId ?? null,
      );
    });

    ctx.actions.register("delete-folder", async (params) => {
      const companyId = requireCompanyId(params?.companyId);
      await ensureBaseSkill(companyId);
      return service.deleteFolder(companyId, { slug: params?.slug, id: params?.id });
    });

    // --- Agent tools (agent.tools.register) ----------------------------------
    // companyId + agentId come from the authenticated tool run context, never
    // from tool params, so an agent cannot reach another company's Base.
    ctx.tools.register(
      "base_list_files",
      {
        displayName: "List Base files",
        description: "List/search the company knowledge base (the Base) by query/tag.",
        parametersSchema: { type: "object", additionalProperties: true },
      },
      async (params, runCtx) => {
        await ensureBaseSkill(runCtx.companyId);
        const documents = await service.listFiles(
          runCtx.companyId,
          (params ?? {}) as Record<string, unknown>,
        );
        const content = documents.length
          ? `Found ${documents.length} file(s):\n${documents.map((d) => `- ${fileSummary(d)}`).join("\n")}`
          : "No matching files in the Base.";
        return { content, data: { documents } };
      },
    );

    ctx.tools.register(
      "base_get_file",
      {
        displayName: "Get Base file",
        description: "Fetch a Base file's full content by slug or id.",
        parametersSchema: { type: "object", additionalProperties: true },
      },
      async (params, runCtx) => {
        await ensureBaseSkill(runCtx.companyId);
        const p = (params ?? {}) as Record<string, unknown>;
        const document = await service.getFile(runCtx.companyId, { slug: p.slug, id: p.id });
        if (!document) return { content: "No matching file in the Base.", data: null };
        return {
          content: `# ${document.title} (slug: ${document.slug})\n\n${document.content}`,
          data: { document },
        };
      },
    );

    ctx.tools.register(
      "base_create_file",
      {
        displayName: "Create Base file",
        description: "Create a new Base file (slug auto-derived from title if omitted).",
        parametersSchema: { type: "object", additionalProperties: true },
      },
      async (params, runCtx) => {
        await ensureBaseSkill(runCtx.companyId);
        const document = await service.createFile(
          runCtx.companyId,
          (params ?? {}) as Record<string, unknown>,
          runCtx.agentId,
        );
        return {
          content: `Created Base file "${document.title}" (slug: ${document.slug}).`,
          data: { document },
        };
      },
    );

    ctx.tools.register(
      "base_update_file",
      {
        displayName: "Update Base file",
        description: "Patch title/content/tags/metadata on a Base file by slug or id.",
        parametersSchema: { type: "object", additionalProperties: true },
      },
      async (params, runCtx) => {
        await ensureBaseSkill(runCtx.companyId);
        const p = (params ?? {}) as Record<string, unknown>;
        const document = await service.updateFile(
          runCtx.companyId,
          { slug: p.slug, id: p.id },
          p.patch,
          runCtx.agentId,
        );
        return {
          content: document
            ? `Updated Base file "${document.title}" (slug: ${document.slug}).`
            : "No matching file to update.",
          data: { document },
        };
      },
    );

    ctx.tools.register(
      "base_delete_file",
      {
        displayName: "Delete Base file",
        description: "Delete a Base file by slug or id.",
        parametersSchema: { type: "object", additionalProperties: true },
      },
      async (params, runCtx) => {
        await ensureBaseSkill(runCtx.companyId);
        const p = (params ?? {}) as Record<string, unknown>;
        const result = await service.deleteFile(runCtx.companyId, { slug: p.slug, id: p.id });
        return {
          content: result.deleted
            ? `Deleted Base file (${result.slug}).`
            : "No matching file to delete.",
          data: result,
        };
      },
    );

    // --- Folder agent tools --------------------------------------------------
    ctx.tools.register(
      "base_create_folder",
      {
        displayName: "Create Base folder",
        description:
          "Create a folder to group Base files. name is required; slug is auto-derived from the name (and de-duplicated) unless an explicit slug is supplied.",
        parametersSchema: { type: "object", additionalProperties: true },
      },
      async (params, runCtx) => {
        await ensureBaseSkill(runCtx.companyId);
        const folder = await service.createFolder(
          runCtx.companyId,
          (params ?? {}) as Record<string, unknown>,
          runCtx.agentId,
        );
        return {
          content: `Created Base folder "${folder.name}" (slug: ${folder.slug}).`,
          data: { folder },
        };
      },
    );

    ctx.tools.register(
      "base_list_folders",
      {
        displayName: "List Base folders",
        description:
          "List the company Base folders (id, slug, name, and how many files each contains).",
        parametersSchema: { type: "object", additionalProperties: true },
      },
      async (_params, runCtx) => {
        await ensureBaseSkill(runCtx.companyId);
        const folders = await service.listFolders(runCtx.companyId);
        const content = folders.length
          ? `Found ${folders.length} folder(s):\n${folders.map((f) => `- ${folderSummary(f)}`).join("\n")}`
          : "No folders in the Base yet.";
        return { content, data: { folders } };
      },
    );

    ctx.tools.register(
      "base_update_folder",
      {
        displayName: "Rename Base folder",
        description:
          "Rename a Base folder (change its display name) by slug or id. The slug is stable and is not changed.",
        parametersSchema: { type: "object", additionalProperties: true },
      },
      async (params, runCtx) => {
        await ensureBaseSkill(runCtx.companyId);
        const p = (params ?? {}) as Record<string, unknown>;
        // Accept either a `patch` object or a flat `name` for convenience.
        const patch = p.patch ?? (p.name != null ? { name: p.name } : undefined);
        const folder = await service.updateFolder(
          runCtx.companyId,
          { slug: p.slug, id: p.id },
          patch,
          runCtx.agentId,
        );
        return {
          content: folder
            ? `Renamed Base folder to "${folder.name}" (slug: ${folder.slug}).`
            : "No matching folder to update.",
          data: { folder },
        };
      },
    );

    ctx.tools.register(
      "base_delete_folder",
      {
        displayName: "Delete Base folder",
        description:
          "Delete a Base folder by slug or id. Files inside it are NOT deleted — they are moved back to the root (no folder).",
        parametersSchema: { type: "object", additionalProperties: true },
      },
      async (params, runCtx) => {
        await ensureBaseSkill(runCtx.companyId);
        const p = (params ?? {}) as Record<string, unknown>;
        const result = await service.deleteFolder(runCtx.companyId, { slug: p.slug, id: p.id });
        return {
          content: result.deleted
            ? `Deleted Base folder (${result.slug}); moved ${result.movedFiles} file(s) to the root.`
            : "No matching folder to delete.",
          data: result,
        };
      },
    );

    ctx.logger.info("Base worker ready", { namespace: ctx.db.namespace });
  },

  async onHealth() {
    return { status: "ok", message: "Base worker is running" };
  },
});

export default plugin;
runWorker(plugin, import.meta.url);
