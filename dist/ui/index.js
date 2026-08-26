// src/ui/index.tsx
import { useEffect, useMemo, useState } from "react";
import {
  usePluginData,
  usePluginAction,
  useHostNavigation
} from "@paperclipai/plugin-sdk/ui";
import { jsx, jsxs } from "react/jsx-runtime";
var inputStyle = {
  padding: "6px 8px",
  borderRadius: 6,
  border: "1px solid var(--border, #cbd5e1)",
  fontSize: 13,
  background: "var(--background, #fff)",
  color: "inherit"
};
var buttonStyle = {
  padding: "6px 12px",
  borderRadius: 6,
  border: "1px solid var(--border, #cbd5e1)",
  background: "var(--background, #fff)",
  fontSize: 13,
  cursor: "pointer"
};
function SlugPill({ slug }) {
  return /* @__PURE__ */ jsx(
    "code",
    {
      style: {
        fontSize: 11,
        padding: "1px 6px",
        borderRadius: 4,
        background: "var(--accent, #f1f5f9)",
        color: "var(--muted-foreground, #475569)",
        whiteSpace: "nowrap"
      },
      children: slug
    }
  );
}
function TagRow({ tags }) {
  if (!tags.length) return null;
  return /* @__PURE__ */ jsx("div", { style: { display: "flex", gap: 6, flexWrap: "wrap" }, children: tags.map((t) => /* @__PURE__ */ jsx("span", { style: { fontSize: 11, padding: "1px 6px", borderRadius: 4, background: "var(--accent, #f1f5f9)" }, children: t }, t)) });
}
var UNFILED = "__unfiled__";
function FileButton({
  d,
  selectedId,
  onSelect
}) {
  return /* @__PURE__ */ jsxs(
    "button",
    {
      onClick: () => onSelect(d.id),
      style: {
        width: "100%",
        textAlign: "left",
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: "8px 10px",
        borderRadius: 8,
        border: "1px solid var(--border, #e2e8f0)",
        background: d.id === selectedId ? "var(--accent, #f1f5f9)" : "var(--background, #fff)",
        cursor: "pointer"
      },
      children: [
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }, children: [
          /* @__PURE__ */ jsx("span", { style: { fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, children: d.title }),
          /* @__PURE__ */ jsx(SlugPill, { slug: d.slug })
        ] }),
        /* @__PURE__ */ jsx(TagRow, { tags: d.tags })
      ]
    }
  );
}
function FileList({
  companyId,
  folders,
  selectedId,
  onSelect,
  refreshKey
}) {
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query), 250);
    return () => clearTimeout(id);
  }, [query]);
  const params = useMemo(
    () => ({
      companyId,
      query: debouncedQuery || void 0,
      tag: tag || void 0,
      _r: refreshKey
    }),
    [companyId, debouncedQuery, tag, refreshKey]
  );
  const { data, loading, error } = usePluginData("documents", params);
  const documents = data?.documents ?? [];
  const grouped = useMemo(() => {
    const byFolder = /* @__PURE__ */ new Map();
    for (const d of documents) {
      const key = d.folderId ?? UNFILED;
      const list = byFolder.get(key) ?? [];
      list.push(d);
      byFolder.set(key, list);
    }
    const sections = [];
    for (const f of folders) {
      sections.push({ key: f.id, label: f.name, docs: byFolder.get(f.id) ?? [] });
    }
    sections.push({ key: UNFILED, label: "Sem pasta", docs: byFolder.get(UNFILED) ?? [] });
    return sections;
  }, [documents, folders]);
  return /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }, children: [
    /* @__PURE__ */ jsx(
      "input",
      {
        style: inputStyle,
        placeholder: "Search title, slug, content\u2026",
        value: query,
        onChange: (e) => setQuery(e.target.value)
      }
    ),
    /* @__PURE__ */ jsx(
      "input",
      {
        style: inputStyle,
        placeholder: "Filter by tag\u2026",
        value: tag,
        onChange: (e) => setTag(e.target.value)
      }
    ),
    error ? /* @__PURE__ */ jsxs("div", { style: { color: "#dc2626", fontSize: 13 }, children: [
      "Failed to load: ",
      error.message
    ] }) : loading && !data ? /* @__PURE__ */ jsx("div", { style: { fontSize: 13, color: "var(--muted-foreground, #64748b)" }, children: "Loading\u2026" }) : documents.length === 0 ? /* @__PURE__ */ jsx("div", { style: { fontSize: 13, color: "var(--muted-foreground, #64748b)" }, children: "No files yet." }) : /* @__PURE__ */ jsx("div", { style: { display: "grid", gap: 12 }, children: grouped.map((section) => {
      const filtering = Boolean(debouncedQuery || tag);
      if (section.docs.length === 0 && (filtering || section.key !== UNFILED)) return null;
      return /* @__PURE__ */ jsxs("div", { style: { display: "grid", gap: 4 }, children: [
        /* @__PURE__ */ jsxs(
          "div",
          {
            style: {
              fontSize: 11,
              fontWeight: 700,
              textTransform: "uppercase",
              letterSpacing: 0.4,
              color: "var(--muted-foreground, #94a3b8)",
              display: "flex",
              justifyContent: "space-between",
              gap: 8
            },
            children: [
              /* @__PURE__ */ jsx("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, children: section.label }),
              /* @__PURE__ */ jsx("span", { children: section.docs.length })
            ]
          }
        ),
        section.docs.length === 0 ? /* @__PURE__ */ jsx("div", { style: { fontSize: 12, color: "var(--muted-foreground, #cbd5e1)", paddingLeft: 2 }, children: "Empty" }) : /* @__PURE__ */ jsx("ul", { style: { listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 4 }, children: section.docs.map((d) => /* @__PURE__ */ jsx("li", { children: /* @__PURE__ */ jsx(FileButton, { d, selectedId, onSelect }) }, d.id)) })
      ] }, section.key);
    }) })
  ] });
}
function NewFolderControl({ companyId, onCreated }) {
  const createFolder = usePluginAction("create-folder");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function create() {
    setBusy(true);
    setError(null);
    try {
      await createFolder({ companyId, name });
      setName("");
      setOpen(false);
      onCreated();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  if (!open) {
    return /* @__PURE__ */ jsx("button", { style: buttonStyle, onClick: () => setOpen(true), children: "+ New folder" });
  }
  return /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 6 }, children: [
    /* @__PURE__ */ jsxs("div", { style: { display: "flex", gap: 6 }, children: [
      /* @__PURE__ */ jsx(
        "input",
        {
          style: { ...inputStyle, flex: 1 },
          placeholder: "Folder name",
          value: name,
          autoFocus: true,
          onChange: (e) => setName(e.target.value),
          onKeyDown: (e) => {
            if (e.key === "Enter" && name.trim()) create();
          }
        }
      ),
      /* @__PURE__ */ jsx("button", { style: buttonStyle, disabled: busy || !name.trim(), onClick: create, children: "Add" }),
      /* @__PURE__ */ jsx("button", { style: buttonStyle, disabled: busy, onClick: () => {
        setOpen(false);
        setName("");
        setError(null);
      }, children: "Cancel" })
    ] }),
    error ? /* @__PURE__ */ jsx("div", { style: { color: "#dc2626", fontSize: 12 }, children: error }) : null
  ] });
}
function FileEditor({
  companyId,
  document,
  onSaved,
  onCancel
}) {
  const createFile = usePluginAction("create-file");
  const updateFile = usePluginAction("update-file");
  const editing = document != null;
  const [title, setTitle] = useState(document?.title ?? "");
  const [slug, setSlug] = useState(document?.slug ?? "");
  const [content, setContent] = useState(document?.content ?? "");
  const [tags, setTags] = useState((document?.tags ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const tagList = useMemo(
    () => tags.split(",").map((t) => t.trim()).filter(Boolean),
    [tags]
  );
  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        const result = await updateFile({
          companyId,
          id: document.id,
          patch: { title, content, tags: tagList }
        });
        const doc = result?.document ?? result;
        onSaved(doc?.id ?? document.id, doc?.slug ?? document.slug);
      } else {
        const result = await createFile({
          companyId,
          title,
          slug: slug || void 0,
          content,
          tags: tagList
        });
        const doc = result?.document ?? result;
        if (doc?.id) onSaved(doc.id, doc.slug);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }, children: [
    /* @__PURE__ */ jsx("h2", { style: { margin: 0, fontSize: 18 }, children: editing ? "Edit file" : "New file" }),
    /* @__PURE__ */ jsx("label", { style: { fontSize: 12, fontWeight: 600 }, children: "Title" }),
    /* @__PURE__ */ jsx("input", { style: inputStyle, placeholder: "Title", value: title, onChange: (e) => setTitle(e.target.value) }),
    /* @__PURE__ */ jsx("label", { style: { fontSize: 12, fontWeight: 600 }, children: "Slug" }),
    editing ? /* @__PURE__ */ jsxs("div", { style: { display: "flex", alignItems: "center", gap: 8 }, children: [
      /* @__PURE__ */ jsx(SlugPill, { slug: document.slug }),
      /* @__PURE__ */ jsxs("span", { style: { fontSize: 12, color: "var(--muted-foreground, #64748b)" }, children: [
        '(stable \u2014 referenced as "consulte a Base: ',
        document.slug,
        '")'
      ] })
    ] }) : /* @__PURE__ */ jsx(
      "input",
      {
        style: inputStyle,
        placeholder: "Optional \u2014 auto-derived from the title if left blank",
        value: slug,
        onChange: (e) => setSlug(e.target.value)
      }
    ),
    /* @__PURE__ */ jsx("label", { style: { fontSize: 12, fontWeight: 600 }, children: "Tags (comma-separated)" }),
    /* @__PURE__ */ jsx("input", { style: inputStyle, placeholder: "e.g. onboarding, policy", value: tags, onChange: (e) => setTags(e.target.value) }),
    /* @__PURE__ */ jsx("label", { style: { fontSize: 12, fontWeight: 600 }, children: "Content (markdown)" }),
    /* @__PURE__ */ jsx(
      "textarea",
      {
        style: { ...inputStyle, minHeight: 240, resize: "vertical", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" },
        placeholder: "# Heading\n\nWrite the knowledge-base content here\u2026",
        value: content,
        onChange: (e) => setContent(e.target.value)
      }
    ),
    error ? /* @__PURE__ */ jsx("div", { style: { color: "#dc2626", fontSize: 12 }, children: error }) : null,
    /* @__PURE__ */ jsxs("div", { style: { display: "flex", gap: 8 }, children: [
      /* @__PURE__ */ jsx("button", { style: buttonStyle, disabled: busy || !title.trim(), onClick: save, children: editing ? "Save changes" : "Create file" }),
      /* @__PURE__ */ jsx("button", { style: buttonStyle, disabled: busy, onClick: onCancel, children: "Cancel" })
    ] })
  ] });
}
function FileDetailPanel({
  companyId,
  folders,
  fileId,
  onChanged,
  onDeleted,
  refreshKey
}) {
  const params = useMemo(() => ({ companyId, id: fileId, _r: refreshKey }), [companyId, fileId, refreshKey]);
  const { data, loading, error, refresh } = usePluginData("document", params);
  const deleteFile = usePluginAction("delete-file");
  const updateFile = usePluginAction("update-file");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);
  useEffect(() => setEditing(false), [fileId]);
  if (loading && !data) return /* @__PURE__ */ jsx("div", { style: { fontSize: 13, color: "var(--muted-foreground, #64748b)" }, children: "Loading file\u2026" });
  if (error) return /* @__PURE__ */ jsxs("div", { style: { color: "#dc2626", fontSize: 13 }, children: [
    "Failed to load: ",
    error.message
  ] });
  if (!data) return /* @__PURE__ */ jsx("div", { style: { fontSize: 13, color: "var(--muted-foreground, #64748b)" }, children: "File not found." });
  const doc = data;
  if (editing) {
    return /* @__PURE__ */ jsx(
      FileEditor,
      {
        companyId,
        document: doc,
        onCancel: () => setEditing(false),
        onSaved: () => {
          setEditing(false);
          refresh();
          onChanged();
        }
      }
    );
  }
  async function remove() {
    setBusy(true);
    setActionError(null);
    try {
      await deleteFile({ companyId, id: doc.id });
      onDeleted();
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function moveToFolder(folderId) {
    setBusy(true);
    setActionError(null);
    try {
      await updateFile({ companyId, id: doc.id, patch: { folder_id: folderId } });
      refresh();
      onChanged();
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }, children: [
    /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 6 }, children: [
      /* @__PURE__ */ jsxs("div", { style: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }, children: [
        /* @__PURE__ */ jsx("h2", { style: { margin: 0, fontSize: 18 }, children: doc.title }),
        /* @__PURE__ */ jsx(SlugPill, { slug: doc.slug })
      ] }),
      /* @__PURE__ */ jsxs("div", { style: { fontSize: 12, color: "var(--muted-foreground, #64748b)" }, children: [
        "Reference it in an instruction as: ",
        /* @__PURE__ */ jsxs("em", { children: [
          "consulte a Base: ",
          doc.slug
        ] })
      ] }),
      /* @__PURE__ */ jsx(TagRow, { tags: doc.tags }),
      /* @__PURE__ */ jsxs("div", { style: { fontSize: 11, color: "var(--muted-foreground, #94a3b8)" }, children: [
        "Updated ",
        new Date(doc.updatedAt).toLocaleString(),
        doc.updatedByAgentName ? ` by ${doc.updatedByAgentName}` : ""
      ] })
    ] }),
    /* @__PURE__ */ jsxs("div", { style: { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }, children: [
      /* @__PURE__ */ jsx("button", { style: buttonStyle, disabled: busy, onClick: () => setEditing(true), children: "Edit" }),
      /* @__PURE__ */ jsx(
        "button",
        {
          style: { ...buttonStyle, borderColor: "#dc2626", color: "#dc2626" },
          disabled: busy,
          onClick: remove,
          children: "Delete"
        }
      ),
      /* @__PURE__ */ jsxs("label", { style: { fontSize: 12, color: "var(--muted-foreground, #64748b)", display: "flex", alignItems: "center", gap: 6 }, children: [
        "Folder",
        /* @__PURE__ */ jsxs(
          "select",
          {
            style: { ...inputStyle, cursor: "pointer" },
            disabled: busy,
            value: doc.folderId ?? "",
            onChange: (e) => moveToFolder(e.target.value === "" ? null : e.target.value),
            children: [
              /* @__PURE__ */ jsx("option", { value: "", children: "Sem pasta (root)" }),
              folders.map((f) => /* @__PURE__ */ jsx("option", { value: f.id, children: f.name }, f.id))
            ]
          }
        )
      ] })
    ] }),
    actionError ? /* @__PURE__ */ jsx("div", { style: { color: "#dc2626", fontSize: 12 }, children: actionError }) : null,
    /* @__PURE__ */ jsxs("div", { children: [
      /* @__PURE__ */ jsx("h3", { style: { margin: "0 0 6px", fontSize: 14 }, children: "Content" }),
      doc.content.trim() ? /* @__PURE__ */ jsx(
        "pre",
        {
          style: {
            margin: 0,
            padding: 12,
            borderRadius: 8,
            border: "1px solid var(--border, #e2e8f0)",
            background: "var(--background, #fff)",
            fontSize: 13,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
          },
          children: doc.content
        }
      ) : /* @__PURE__ */ jsx("div", { style: { fontSize: 13, color: "var(--muted-foreground, #64748b)" }, children: "Empty file." })
    ] })
  ] });
}
function BasePage({ context }) {
  const companyId = context?.companyId ?? null;
  const [selectedId, setSelectedId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const bump = () => setRefreshKey((k) => k + 1);
  if (!companyId) {
    return /* @__PURE__ */ jsx("div", { style: { padding: 24 }, children: "No active company." });
  }
  return /* @__PURE__ */ jsx(BasePageBody, { companyId, selectedId, setSelectedId, creating, setCreating, refreshKey, bump });
}
function BasePageBody({
  companyId,
  selectedId,
  setSelectedId,
  creating,
  setCreating,
  refreshKey,
  bump
}) {
  const folderParams = useMemo(() => ({ companyId, _r: refreshKey }), [companyId, refreshKey]);
  const { data: folderData } = usePluginData("folders", folderParams);
  const folders = folderData?.folders ?? [];
  return /* @__PURE__ */ jsxs("div", { style: { padding: 24, display: "grid", gap: 16, gridTemplateColumns: "minmax(260px, 360px) 1fr", alignItems: "start" }, children: [
    /* @__PURE__ */ jsxs("div", { style: { display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }, children: [
      /* @__PURE__ */ jsxs("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }, children: [
        /* @__PURE__ */ jsx("h1", { style: { margin: 0, fontSize: 20 }, children: "Base" }),
        /* @__PURE__ */ jsx("button", { style: buttonStyle, onClick: () => {
          setCreating(true);
          setSelectedId(null);
        }, children: "+ New file" })
      ] }),
      /* @__PURE__ */ jsx(NewFolderControl, { companyId, onCreated: bump }),
      /* @__PURE__ */ jsx(FileList, { companyId, folders, selectedId, onSelect: (id) => {
        setSelectedId(id);
        setCreating(false);
      }, refreshKey })
    ] }),
    /* @__PURE__ */ jsx("div", { style: { minWidth: 0, padding: 16, border: "1px solid var(--border, #e2e8f0)", borderRadius: 12, background: "var(--background, #fff)" }, children: creating ? /* @__PURE__ */ jsx(
      FileEditor,
      {
        companyId,
        document: null,
        onCancel: () => setCreating(false),
        onSaved: (id) => {
          setCreating(false);
          setSelectedId(id);
          bump();
        }
      }
    ) : selectedId ? /* @__PURE__ */ jsx(
      FileDetailPanel,
      {
        companyId,
        folders,
        fileId: selectedId,
        onChanged: bump,
        onDeleted: () => {
          setSelectedId(null);
          bump();
        },
        refreshKey
      }
    ) : /* @__PURE__ */ jsxs("div", { style: { fontSize: 14, color: "var(--muted-foreground, #64748b)" }, children: [
      "Select a file to view it, or create a new one. Agents read these files with",
      /* @__PURE__ */ jsx("code", { style: { margin: "0 4px" }, children: "base_get_file" }),
      " when an instruction cites a slug."
    ] }) })
  ] });
}
function BaseIcon() {
  return /* @__PURE__ */ jsxs(
    "svg",
    {
      xmlns: "http://www.w3.org/2000/svg",
      width: "16",
      height: "16",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "2",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      className: "h-4 w-4",
      "aria-hidden": "true",
      children: [
        /* @__PURE__ */ jsx("path", { d: "m16 6 4 14" }),
        /* @__PURE__ */ jsx("path", { d: "M12 6v14" }),
        /* @__PURE__ */ jsx("path", { d: "M8 8v12" }),
        /* @__PURE__ */ jsx("path", { d: "M4 4v16" })
      ]
    }
  );
}
function BaseSidebar(_props) {
  const hostNavigation = useHostNavigation();
  return /* @__PURE__ */ jsxs(
    "a",
    {
      ...hostNavigation.linkProps("/base"),
      className: "flex items-center gap-2.5 rounded-md px-3 py-2 text-[13px] font-medium text-foreground/80 transition-colors hover:bg-accent/50 hover:text-foreground",
      children: [
        /* @__PURE__ */ jsx("span", { className: "relative shrink-0", children: /* @__PURE__ */ jsx(BaseIcon, {}) }),
        /* @__PURE__ */ jsx("span", { children: "Base" })
      ]
    }
  );
}
export {
  BasePage,
  BaseSidebar
};
//# sourceMappingURL=index.js.map
