import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  usePluginData,
  usePluginAction,
  useHostNavigation,
  type PluginPageProps,
  type PluginSidebarProps,
  type PluginBridgeError,
} from "@paperclipai/plugin-sdk/ui";

// --- DTO shapes (mirror base-core; the UI bundle is independent of the worker) --

interface BaseDocument {
  id: string;
  slug: string;
  title: string;
  content: string;
  tags: string[];
  metadata: Record<string, unknown>;
  folderId: string | null;
  createdByAgentName: string | null;
  updatedByAgentName: string | null;
  createdAt: string;
  updatedAt: string;
}

interface BaseDocumentSummary {
  id: string;
  slug: string;
  title: string;
  tags: string[];
  folderId: string | null;
  updatedAt: string;
}

interface BaseFolderSummary {
  id: string;
  slug: string;
  name: string;
  fileCount: number;
  updatedAt: string;
}

const inputStyle: CSSProperties = {
  padding: "6px 8px",
  borderRadius: 6,
  border: "1px solid var(--border, #cbd5e1)",
  fontSize: 13,
  background: "var(--background, #fff)",
  color: "inherit",
};

const buttonStyle: CSSProperties = {
  padding: "6px 12px",
  borderRadius: 6,
  border: "1px solid var(--border, #cbd5e1)",
  background: "var(--background, #fff)",
  fontSize: 13,
  cursor: "pointer",
};

function SlugPill({ slug }: { slug: string }) {
  return (
    <code
      style={{
        fontSize: 11,
        padding: "1px 6px",
        borderRadius: 4,
        background: "var(--accent, #f1f5f9)",
        color: "var(--muted-foreground, #475569)",
        whiteSpace: "nowrap",
      }}
    >
      {slug}
    </code>
  );
}

function TagRow({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      {tags.map((t) => (
        <span key={t} style={{ fontSize: 11, padding: "1px 6px", borderRadius: 4, background: "var(--accent, #f1f5f9)" }}>
          {t}
        </span>
      ))}
    </div>
  );
}

// --- File list (master) ------------------------------------------------------

const UNFILED = "__unfiled__";

function FileButton({
  d,
  selectedId,
  onSelect,
}: {
  d: BaseDocumentSummary;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      onClick={() => onSelect(d.id)}
      style={{
        width: "100%",
        textAlign: "left",
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: "8px 10px",
        borderRadius: 8,
        border: "1px solid var(--border, #e2e8f0)",
        background: d.id === selectedId ? "var(--accent, #f1f5f9)" : "var(--background, #fff)",
        cursor: "pointer",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
        <span style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {d.title}
        </span>
        <SlugPill slug={d.slug} />
      </div>
      <TagRow tags={d.tags} />
    </button>
  );
}

function FileList({
  companyId,
  folders,
  selectedId,
  onSelect,
  refreshKey,
}: {
  companyId: string;
  folders: BaseFolderSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  refreshKey: number;
}) {
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  // Debounce the free-text query so we don't refetch on every keystroke.
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query), 250);
    return () => clearTimeout(id);
  }, [query]);

  const params = useMemo(
    () => ({
      companyId,
      query: debouncedQuery || undefined,
      tag: tag || undefined,
      _r: refreshKey,
    }),
    [companyId, debouncedQuery, tag, refreshKey],
  );

  const { data, loading, error } = usePluginData<{ documents: BaseDocumentSummary[] }>("documents", params);
  const documents = data?.documents ?? [];

  // Group the (already filtered) documents by folder. Files with no folder land
  // under "Sem pasta" (root). Folders are shown in the order the worker returns
  // them (by name); the root group is always last.
  const grouped = useMemo(() => {
    const byFolder = new Map<string, BaseDocumentSummary[]>();
    for (const d of documents) {
      const key = d.folderId ?? UNFILED;
      const list = byFolder.get(key) ?? [];
      list.push(d);
      byFolder.set(key, list);
    }
    const sections: { key: string; label: string; docs: BaseDocumentSummary[] }[] = [];
    for (const f of folders) {
      sections.push({ key: f.id, label: f.name, docs: byFolder.get(f.id) ?? [] });
    }
    sections.push({ key: UNFILED, label: "Sem pasta", docs: byFolder.get(UNFILED) ?? [] });
    return sections;
  }, [documents, folders]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
      <input
        style={inputStyle}
        placeholder="Search title, slug, content…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <input
        style={inputStyle}
        placeholder="Filter by tag…"
        value={tag}
        onChange={(e) => setTag(e.target.value)}
      />

      {error ? (
        <div style={{ color: "#dc2626", fontSize: 13 }}>Failed to load: {error.message}</div>
      ) : loading && !data ? (
        <div style={{ fontSize: 13, color: "var(--muted-foreground, #64748b)" }}>Loading…</div>
      ) : documents.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--muted-foreground, #64748b)" }}>No files yet.</div>
      ) : (
        <div style={{ display: "grid", gap: 12 }}>
          {grouped.map((section) => {
            // Hide empty folders while a search/tag filter is narrowing results,
            // but always keep the root group so newly-created files are visible.
            const filtering = Boolean(debouncedQuery || tag);
            if (section.docs.length === 0 && (filtering || section.key !== UNFILED)) return null;
            return (
              <div key={section.key} style={{ display: "grid", gap: 4 }}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    textTransform: "uppercase",
                    letterSpacing: 0.4,
                    color: "var(--muted-foreground, #94a3b8)",
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{section.label}</span>
                  <span>{section.docs.length}</span>
                </div>
                {section.docs.length === 0 ? (
                  <div style={{ fontSize: 12, color: "var(--muted-foreground, #cbd5e1)", paddingLeft: 2 }}>Empty</div>
                ) : (
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }}>
                    {section.docs.map((d) => (
                      <li key={d.id}>
                        <FileButton d={d} selectedId={selectedId} onSelect={onSelect} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Inline "create a folder" control shown above the grouped file list. */
function NewFolderControl({ companyId, onCreated }: { companyId: string; onCreated: () => void }) {
  const createFolder = usePluginAction("create-folder");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await createFolder({ companyId, name });
      setName("");
      setOpen(false);
      onCreated();
    } catch (err) {
      setError((err as PluginBridgeError).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button style={buttonStyle} onClick={() => setOpen(true)}>+ New folder</button>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          style={{ ...inputStyle, flex: 1 }}
          placeholder="Folder name"
          value={name}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) create(); }}
        />
        <button style={buttonStyle} disabled={busy || !name.trim()} onClick={create}>Add</button>
        <button style={buttonStyle} disabled={busy} onClick={() => { setOpen(false); setName(""); setError(null); }}>Cancel</button>
      </div>
      {error ? <div style={{ color: "#dc2626", fontSize: 12 }}>{error}</div> : null}
    </div>
  );
}

// --- File editor (create + edit share one form) ------------------------------

function FileEditor({
  companyId,
  document,
  onSaved,
  onCancel,
}: {
  companyId: string;
  /** null => create mode; a document => edit mode. */
  document: BaseDocument | null;
  onSaved: (id: string, slug: string) => void;
  onCancel: () => void;
}) {
  const createFile = usePluginAction("create-file");
  const updateFile = usePluginAction("update-file");
  const editing = document != null;

  const [title, setTitle] = useState(document?.title ?? "");
  const [slug, setSlug] = useState(document?.slug ?? "");
  const [content, setContent] = useState(document?.content ?? "");
  const [tags, setTags] = useState((document?.tags ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tagList = useMemo(
    () => tags.split(",").map((t) => t.trim()).filter(Boolean),
    [tags],
  );

  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        const result = (await updateFile({
          companyId,
          id: document.id,
          patch: { title, content, tags: tagList },
        })) as { document?: BaseDocument } | BaseDocument | null;
        const doc = (result as { document?: BaseDocument })?.document ?? (result as BaseDocument);
        onSaved(doc?.id ?? document.id, doc?.slug ?? document.slug);
      } else {
        const result = (await createFile({
          companyId,
          title,
          slug: slug || undefined,
          content,
          tags: tagList,
        })) as { document?: BaseDocument } | BaseDocument;
        const doc = (result as { document?: BaseDocument })?.document ?? (result as BaseDocument);
        if (doc?.id) onSaved(doc.id, doc.slug);
      }
    } catch (err) {
      setError((err as PluginBridgeError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
      <h2 style={{ margin: 0, fontSize: 18 }}>{editing ? "Edit file" : "New file"}</h2>
      <label style={{ fontSize: 12, fontWeight: 600 }}>Title</label>
      <input style={inputStyle} placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />

      <label style={{ fontSize: 12, fontWeight: 600 }}>Slug</label>
      {editing ? (
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <SlugPill slug={document.slug} />
          <span style={{ fontSize: 12, color: "var(--muted-foreground, #64748b)" }}>
            (stable — referenced as "consulte a Base: {document.slug}")
          </span>
        </div>
      ) : (
        <input
          style={inputStyle}
          placeholder="Optional — auto-derived from the title if left blank"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
        />
      )}

      <label style={{ fontSize: 12, fontWeight: 600 }}>Tags (comma-separated)</label>
      <input style={inputStyle} placeholder="e.g. onboarding, policy" value={tags} onChange={(e) => setTags(e.target.value)} />

      <label style={{ fontSize: 12, fontWeight: 600 }}>Content (markdown)</label>
      <textarea
        style={{ ...inputStyle, minHeight: 240, resize: "vertical", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}
        placeholder="# Heading&#10;&#10;Write the knowledge-base content here…"
        value={content}
        onChange={(e) => setContent(e.target.value)}
      />

      {error ? <div style={{ color: "#dc2626", fontSize: 12 }}>{error}</div> : null}
      <div style={{ display: "flex", gap: 8 }}>
        <button style={buttonStyle} disabled={busy || !title.trim()} onClick={save}>
          {editing ? "Save changes" : "Create file"}
        </button>
        <button style={buttonStyle} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

// --- File detail (record + content + controls) -------------------------------

function FileDetailPanel({
  companyId,
  folders,
  fileId,
  onChanged,
  onDeleted,
  refreshKey,
}: {
  companyId: string;
  folders: BaseFolderSummary[];
  fileId: string;
  onChanged: () => void;
  onDeleted: () => void;
  refreshKey: number;
}) {
  const params = useMemo(() => ({ companyId, id: fileId, _r: refreshKey }), [companyId, fileId, refreshKey]);
  const { data, loading, error, refresh } = usePluginData<BaseDocument | null>("document", params);

  const deleteFile = usePluginAction("delete-file");
  const updateFile = usePluginAction("update-file");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Reset the edit view when the selected file changes.
  useEffect(() => setEditing(false), [fileId]);

  if (loading && !data) return <div style={{ fontSize: 13, color: "var(--muted-foreground, #64748b)" }}>Loading file…</div>;
  if (error) return <div style={{ color: "#dc2626", fontSize: 13 }}>Failed to load: {error.message}</div>;
  if (!data) return <div style={{ fontSize: 13, color: "var(--muted-foreground, #64748b)" }}>File not found.</div>;

  const doc = data;

  if (editing) {
    return (
      <FileEditor
        companyId={companyId}
        document={doc}
        onCancel={() => setEditing(false)}
        onSaved={() => { setEditing(false); refresh(); onChanged(); }}
      />
    );
  }

  async function remove() {
    setBusy(true);
    setActionError(null);
    try {
      await deleteFile({ companyId, id: doc.id });
      onDeleted();
    } catch (err) {
      setActionError((err as PluginBridgeError).message);
    } finally {
      setBusy(false);
    }
  }

  async function moveToFolder(folderId: string | null) {
    setBusy(true);
    setActionError(null);
    try {
      // folder_id null moves the file back to the root (no folder).
      await updateFile({ companyId, id: doc.id, patch: { folder_id: folderId } });
      refresh();
      onChanged();
    } catch (err) {
      setActionError((err as PluginBridgeError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>{doc.title}</h2>
          <SlugPill slug={doc.slug} />
        </div>
        <div style={{ fontSize: 12, color: "var(--muted-foreground, #64748b)" }}>
          Reference it in an instruction as: <em>consulte a Base: {doc.slug}</em>
        </div>
        <TagRow tags={doc.tags} />
        <div style={{ fontSize: 11, color: "var(--muted-foreground, #94a3b8)" }}>
          Updated {new Date(doc.updatedAt).toLocaleString()}
          {doc.updatedByAgentName ? ` by ${doc.updatedByAgentName}` : ""}
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <button style={buttonStyle} disabled={busy} onClick={() => setEditing(true)}>Edit</button>
        <button
          style={{ ...buttonStyle, borderColor: "#dc2626", color: "#dc2626" }}
          disabled={busy}
          onClick={remove}
        >
          Delete
        </button>
        <label style={{ fontSize: 12, color: "var(--muted-foreground, #64748b)", display: "flex", alignItems: "center", gap: 6 }}>
          Folder
          <select
            style={{ ...inputStyle, cursor: "pointer" }}
            disabled={busy}
            value={doc.folderId ?? ""}
            onChange={(e) => moveToFolder(e.target.value === "" ? null : e.target.value)}
          >
            <option value="">Sem pasta (root)</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        </label>
      </div>
      {actionError ? <div style={{ color: "#dc2626", fontSize: 12 }}>{actionError}</div> : null}

      <div>
        <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>Content</h3>
        {doc.content.trim() ? (
          <pre
            style={{
              margin: 0,
              padding: 12,
              borderRadius: 8,
              border: "1px solid var(--border, #e2e8f0)",
              background: "var(--background, #fff)",
              fontSize: 13,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            }}
          >
            {doc.content}
          </pre>
        ) : (
          <div style={{ fontSize: 13, color: "var(--muted-foreground, #64748b)" }}>Empty file.</div>
        )}
      </div>
    </div>
  );
}

export function BasePage({ context }: PluginPageProps) {
  const companyId = context?.companyId ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // Bumped on any mutation to re-run the dependent list/detail queries.
  const [refreshKey, setRefreshKey] = useState(0);
  const bump = () => setRefreshKey((k) => k + 1);

  if (!companyId) {
    return <div style={{ padding: 24 }}>No active company.</div>;
  }

  return <BasePageBody companyId={companyId} selectedId={selectedId} setSelectedId={setSelectedId} creating={creating} setCreating={setCreating} refreshKey={refreshKey} bump={bump} />;
}

/** Inner body — split out so the folders fetch hook has a guaranteed companyId. */
function BasePageBody({
  companyId,
  selectedId,
  setSelectedId,
  creating,
  setCreating,
  refreshKey,
  bump,
}: {
  companyId: string;
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  creating: boolean;
  setCreating: (v: boolean) => void;
  refreshKey: number;
  bump: () => void;
}) {
  const folderParams = useMemo(() => ({ companyId, _r: refreshKey }), [companyId, refreshKey]);
  const { data: folderData } = usePluginData<{ folders: BaseFolderSummary[] }>("folders", folderParams);
  const folders = folderData?.folders ?? [];

  return (
    <div style={{ padding: 24, display: "grid", gap: 16, gridTemplateColumns: "minmax(260px, 360px) 1fr", alignItems: "start" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <h1 style={{ margin: 0, fontSize: 20 }}>Base</h1>
          <button style={buttonStyle} onClick={() => { setCreating(true); setSelectedId(null); }}>
            + New file
          </button>
        </div>
        <NewFolderControl companyId={companyId} onCreated={bump} />
        <FileList companyId={companyId} folders={folders} selectedId={selectedId} onSelect={(id) => { setSelectedId(id); setCreating(false); }} refreshKey={refreshKey} />
      </div>
      <div style={{ minWidth: 0, padding: 16, border: "1px solid var(--border, #e2e8f0)", borderRadius: 12, background: "var(--background, #fff)" }}>
        {creating ? (
          <FileEditor
            companyId={companyId}
            document={null}
            onCancel={() => setCreating(false)}
            onSaved={(id) => { setCreating(false); setSelectedId(id); bump(); }}
          />
        ) : selectedId ? (
          <FileDetailPanel
            companyId={companyId}
            folders={folders}
            fileId={selectedId}
            onChanged={bump}
            onDeleted={() => { setSelectedId(null); bump(); }}
            refreshKey={refreshKey}
          />
        ) : (
          <div style={{ fontSize: 14, color: "var(--muted-foreground, #64748b)" }}>
            Select a file to view it, or create a new one. Agents read these files with
            <code style={{ margin: "0 4px" }}>base_get_file</code> when an instruction cites a slug.
          </div>
        )}
      </div>
    </div>
  );
}

/** Base icon — inline lucide "library" so the nav item carries an icon. */
function BaseIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true">
      <path d="m16 6 4 14" />
      <path d="M12 6v14" />
      <path d="M8 8v12" />
      <path d="M4 4v16" />
    </svg>
  );
}

export function BaseSidebar(_props: PluginSidebarProps) {
  const hostNavigation = useHostNavigation();
  return (
    <a
      {...hostNavigation.linkProps("/base")}
      className="flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-accent/50 hover:text-foreground"
    >
      <span className="relative shrink-0">
        <BaseIcon />
      </span>
      <span>Base</span>
    </a>
  );
}
