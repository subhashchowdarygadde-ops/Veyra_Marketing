"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Badge, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import {
  ApiError,
  del,
  get,
  patch,
  post,
  uploadFile,
  type Asset,
  type AssetDetail,
  type AssetFolder,
  type Brand,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const USAGE_LINKS: Record<AssetDetail["used_in"][number]["type"], (id: string) => string> = {
  email_template: (id) => `/content/templates/${id}`,
  saved_section: () => "/content/saved-sections",
  landing_page: (id) => `/forms-pages/pages/${id}`,
  brand_kit: () => "/content/brand-kits",
  campaign: (id) => `/campaigns/${id}`,
};
const USAGE_LABELS: Record<AssetDetail["used_in"][number]["type"], string> = {
  email_template: "Email template",
  saved_section: "Saved section",
  landing_page: "Landing page",
  brand_kit: "Brand kit",
  campaign: "Campaign",
};

const formatSize = (b: number) =>
  b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

/** Content › Assets: the organization's images and documents, by folder, with where each is used. */
export default function AssetsPage() {
  const { permissions, allBrands } = useSession();
  const canWrite = permissions.has("assets.write");
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const folders = useLoad(() => get<AssetFolder[]>("/asset-folders"));
  const [folder, setFolder] = useState<string>("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<"" | "image" | "document">("");
  const [brandId, setBrandId] = useState<string>("");
  const assets = useLoad(() => {
    const p = new URLSearchParams({ limit: "96" });
    if (folder) p.set("folder_id", folder);
    if (search) p.set("q", search);
    if (kind) p.set("kind", kind);
    if (brandId) p.set("brand_id", brandId);
    return get<Asset[]>(`/assets?${p}`);
  }, [folder, search, kind, brandId]);
  const [selected, setSelected] = useState<string | null>(null);
  const [newFolder, setNewFolder] = useState("");
  const action = useAction();
  const upload = useAction();
  const usableBrands = brands.data?.filter((b) => !b.archived_at) ?? [];
  const uploadBrand = brandId || usableBrands[0]?.id || "";

  async function addFolder(e: FormEvent) {
    e.preventDefault();
    const created = await action.run(() =>
      post<AssetFolder>("/asset-folders", {
        name: newFolder,
        brand_id: brandId || (allBrands ? null : uploadBrand),
      }),
    );
    if (created) {
      setNewFolder("");
      await folders.reload();
    }
  }

  async function onUpload(files: FileList | null) {
    if (!files?.length) return;
    const target = folder && folder !== "none" ? folder : null;
    for (const file of [...files]) {
      const id = await upload.run(() => uploadFile(file, "asset", uploadBrand || null, target));
      if (!id) break;
      setSelected(id);
    }
    await assets.reload();
  }

  async function removeFolder(id: string) {
    if (await action.run(() => del(`/asset-folders/${id}`))) {
      if (folder === id) setFolder("");
      await folders.reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Assets"
        description="Images and documents for your emails and pages. Files that are in use can't be deleted until they are removed from where they're used."
      />
      <ErrorAlert error={assets.error ?? folders.error ?? action.error ?? upload.error} />
      <div className="row section" style={{ flexWrap: "wrap", alignItems: "flex-end" }}>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(q.trim());
          }}
        >
          <Field label="Search" name="asset-q">
            <input
              id="asset-q"
              value={q}
              maxLength={100}
              placeholder="Name, file name or alt text"
              onChange={(e) => setQ(e.target.value)}
            />
          </Field>
          <button className="btn" type="submit">
            Search
          </button>
        </form>
        <Field label="Type" name="asset-kind">
          <select id="asset-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="">All files</option>
            <option value="image">Images</option>
            <option value="document">Documents</option>
          </select>
        </Field>
        {usableBrands.length > 1 && (
          <Field label="Brand" name="asset-brand">
            <select id="asset-brand" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
              <option value="">All brands</option>
              {usableBrands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {canWrite && (
          <label className="btn btn-primary">
            {upload.pending ? "Uploading…" : "Upload files"}
            <input
              type="file"
              multiple
              className="sr-only"
              accept="image/png,image/jpeg,image/gif,image/webp,application/pdf"
              disabled={upload.pending || !uploadBrand}
              onChange={(e) => void onUpload(e.target.files)}
            />
          </label>
        )}
      </div>

      <div className="asset-layout">
        <nav aria-label="Folders" className="stack">
          <button className="btn btn-ghost btn-sm" aria-pressed={folder === ""} onClick={() => setFolder("")}>
            All files
          </button>
          <button
            className="btn btn-ghost btn-sm"
            aria-pressed={folder === "none"}
            onClick={() => setFolder("none")}
          >
            Not in a folder
          </button>
          {folders.data?.map((f) => (
            <div key={f.id} className="row" style={{ justifyContent: "space-between" }}>
              <button
                className="btn btn-ghost btn-sm"
                aria-pressed={folder === f.id}
                onClick={() => setFolder(f.id)}
              >
                {f.parent_id ? "↳ " : ""}
                {f.name}
              </button>
              {canWrite && (
                <button
                  className="btn btn-ghost btn-sm"
                  aria-label={`Delete folder ${f.name}`}
                  disabled={action.pending}
                  onClick={() => void removeFolder(f.id)}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          {canWrite && (
            <form onSubmit={addFolder} className="stack">
              <label className="sr-only" htmlFor="new-folder">
                New folder name
              </label>
              <input
                id="new-folder"
                value={newFolder}
                maxLength={80}
                placeholder="New folder"
                onChange={(e) => setNewFolder(e.target.value)}
              />
              <button className="btn btn-sm" type="submit" disabled={!newFolder.trim() || action.pending}>
                Add folder
              </button>
            </form>
          )}
        </nav>

        <section aria-label="Files">
          {assets.data?.length === 0 ? (
            <EmptyState title="No files here">
              {canWrite
                ? "Upload images or PDFs, or choose another folder."
                : "Nothing has been uploaded here yet."}
            </EmptyState>
          ) : (
            <div className="asset-grid">
              {assets.data?.map((a) => (
                <button
                  key={a.id}
                  className="asset-card"
                  aria-pressed={selected === a.id}
                  onClick={() => setSelected(a.id)}
                >
                  <div className="asset-thumb">
                    {a.mime_type.startsWith("image/") ? (
                      <img src={`/api/v1/files/${a.id}/content`} alt={a.alt_text} />
                    ) : (
                      <span className="small muted">
                        {a.mime_type === "application/pdf" ? "PDF" : "File"}
                      </span>
                    )}
                  </div>
                  <div className="small">
                    <strong>{a.name}</strong>
                  </div>
                  <div className="small muted">
                    {a.width && a.height ? `${a.width} × ${a.height} · ` : ""}
                    {formatSize(a.size_bytes)}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {selected && (
          <AssetPanel
            key={selected}
            id={selected}
            folders={folders.data ?? []}
            canWrite={canWrite}
            onChanged={() => void assets.reload()}
            onDeleted={() => {
              setSelected(null);
              void assets.reload();
            }}
          />
        )}
      </div>
    </>
  );
}

function AssetPanel({
  id,
  folders,
  canWrite,
  onChanged,
  onDeleted,
}: {
  id: string;
  folders: AssetFolder[];
  canWrite: boolean;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const asset = useLoad(() => get<AssetDetail>(`/assets/${id}`), [id]);
  const save = useAction();
  const remove = useAction();
  const [form, setForm] = useState({ name: "", alt_text: "", tags: "", folder_id: "" });
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (asset.data)
      setForm({
        name: asset.data.name,
        alt_text: asset.data.alt_text,
        tags: asset.data.tags.join(", "),
        folder_id: asset.data.folder_id ?? "",
      });
  }, [asset.data]);
  const fields = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const a = asset.data;
  if (!a)
    return (
      <aside aria-label="File details">{asset.error ? <ErrorAlert error={asset.error} /> : "Loading…"}</aside>
    );
  const usable = folders.filter((f) => f.brand_id === null || f.brand_id === a.brand_id);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const res = await save.run(() =>
      patch<AssetDetail>(`/assets/${id}`, {
        name: form.name,
        alt_text: form.alt_text,
        tags: form.tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        folder_id: form.folder_id || null,
      }),
    );
    if (res) {
      setSaved(true);
      await asset.reload();
      onChanged();
    }
  }

  return (
    <aside aria-label="File details" className="card stack">
      <h3 style={{ margin: 0, wordBreak: "break-word" }}>{a.name}</h3>
      <p className="small muted" style={{ margin: 0 }}>
        {a.filename} · {formatSize(a.size_bytes)}
        {a.width && a.height ? ` · ${a.width} × ${a.height} px` : ""}
      </p>
      <a className="small" href={`/api/v1/files/${a.id}/content`} target="_blank" rel="noreferrer">
        Open file
      </a>
      <form onSubmit={(e) => void onSave(e)} className="stack">
        <Field label="Name" name="asset-name" error={fields.name}>
          <input
            id="asset-name"
            value={form.name}
            maxLength={200}
            disabled={!canWrite}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        {a.mime_type.startsWith("image/") && (
          <Field
            label="Alt text"
            name="asset-alt"
            hint="Describes the image for people who can't see it."
            error={fields.alt_text}
          >
            <input
              id="asset-alt"
              value={form.alt_text}
              maxLength={300}
              disabled={!canWrite}
              onChange={(e) => setForm({ ...form, alt_text: e.target.value })}
            />
          </Field>
        )}
        <Field label="Tags" name="asset-tags" hint="Separated by commas." error={fields.tags}>
          <input
            id="asset-tags"
            value={form.tags}
            disabled={!canWrite}
            onChange={(e) => setForm({ ...form, tags: e.target.value })}
          />
        </Field>
        <Field label="Folder" name="asset-folder" error={fields.folder_id}>
          <select
            id="asset-folder"
            value={form.folder_id}
            disabled={!canWrite}
            onChange={(e) => setForm({ ...form, folder_id: e.target.value })}
          >
            <option value="">Not in a folder</option>
            {usable.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </Field>
        <ErrorAlert error={save.error} />
        {canWrite && (
          <div className="row">
            <button className="btn btn-primary btn-sm" type="submit" disabled={save.pending}>
              Save
            </button>
            {saved && (
              <span className="small" role="status">
                Saved
              </span>
            )}
          </div>
        )}
      </form>
      <div>
        <h4 style={{ marginBottom: 4 }}>Used in</h4>
        {a.used_in.length === 0 ? (
          <p className="small muted">Not used anywhere.</p>
        ) : (
          <ul className="small">
            {a.used_in.map((u) => (
              <li key={`${u.type}-${u.id}`}>
                <Badge>{USAGE_LABELS[u.type]}</Badge> <Link href={USAGE_LINKS[u.type](u.id)}>{u.name}</Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      {canWrite && (
        <>
          <ErrorAlert error={remove.error} />
          <button
            className="btn btn-danger btn-sm"
            disabled={remove.pending || a.used_in.length > 0}
            title={a.used_in.length > 0 ? "Remove it from where it is used first" : undefined}
            onClick={() => void remove.run(() => del(`/assets/${id}`)).then((ok) => ok && onDeleted())}
          >
            Delete file
          </button>
        </>
      )}
    </aside>
  );
}
