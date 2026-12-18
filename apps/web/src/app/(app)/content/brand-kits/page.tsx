"use client";

import { FONT_STACKS, type BrandKit, type FontKey } from "@veyra-marketing/content-model";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ColorField } from "@/components/email-editor";
import { ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import { get, put, uploadFile, type Brand } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const FONTS: Record<FontKey, string> = {
  system: "System sans-serif",
  arial: "Arial",
  georgia: "Georgia",
  verdana: "Verdana",
  trebuchet: "Trebuchet MS",
  courier: "Courier New",
};

export default function BrandKitsPage() {
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const [brandId, setBrandId] = useState("");
  const active = brands.data?.filter((b) => !b.archived_at) ?? [];
  const chosen = active.find((b) => b.id === brandId) ?? active.find((b) => b.is_default) ?? active[0];

  return (
    <>
      <PageHeader
        title="Brand kits"
        description="The logo, colours and font that new emails of a brand start with. The legal footer and postal address are under Settings › Brands."
      />
      <ErrorAlert error={brands.error} />
      {active.length > 1 && (
        <div className="field" style={{ maxWidth: 320 }}>
          <label htmlFor="kit-brand">Brand</label>
          <select id="kit-brand" value={chosen?.id ?? ""} onChange={(e) => setBrandId(e.target.value)}>
            {active.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {chosen && <KitForm key={chosen.id} brand={chosen} onSaved={() => void brands.reload()} />}
    </>
  );
}

function KitForm({ brand, onSaved }: { brand: Brand; onSaved: () => void }) {
  const { permissions } = useSession();
  const readOnly = !permissions.has("brand_kit.manage");
  const [kit, setKit] = useState<BrandKit>(brand.kit);
  const [saved, setSaved] = useState(false);
  const save = useAction();
  const upload = useAction();
  useEffect(() => setSaved(false), [kit]);
  const set = (patch: Partial<BrandKit>) => setKit((k) => ({ ...k, ...patch }));

  return (
    <form
      className="section"
      onSubmit={(e) => {
        e.preventDefault();
        void save
          .run(() => put<Brand>(`/brands/${brand.id}/kit`, kit))
          .then((b) => {
            if (b) {
              setSaved(true);
              onSaved();
            }
          });
      }}
    >
      <h2>{brand.name}</h2>
      <ErrorAlert error={save.error ?? upload.error} />
      {saved && <Notice>Brand kit saved.</Notice>}
      <div className="field">
        <span className="label">Logo</span>
        {kit.logo_file_id ? (
          <img
            src={`/api/v1/files/${kit.logo_file_id}/content`}
            alt={`${brand.name} logo`}
            style={{ maxWidth: 240, maxHeight: 96 }}
          />
        ) : (
          <span className="small muted">
            No logo yet. PNG, JPEG, GIF or WebP; a wide logo around 320 pixels works well.
          </span>
        )}
        {!readOnly && (
          <div className="row">
            <label className="btn btn-sm">
              {kit.logo_file_id ? "Replace logo" : "Upload logo"}
              <input
                type="file"
                className="sr-only"
                accept="image/png,image/jpeg,image/gif,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file)
                    void upload
                      .run(() => uploadFile(file, "asset", brand.id))
                      .then((id) => id && set({ logo_file_id: id }));
                }}
              />
            </label>
            {kit.logo_file_id && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => set({ logo_file_id: null })}
              >
                Remove logo
              </button>
            )}
          </div>
        )}
        {upload.pending && <span className="small">Uploading…</span>}
      </div>
      <div className="grid-2">
        <ColorField
          label="Primary colour (buttons, links)"
          name="kit-primary"
          value={kit.primary_color}
          readOnly={readOnly}
          onChange={(c) => c && set({ primary_color: c })}
        />
        <ColorField
          label="Text colour"
          name="kit-text"
          value={kit.text_color}
          readOnly={readOnly}
          onChange={(c) => c && set({ text_color: c })}
        />
        <ColorField
          label="Page background"
          name="kit-bg"
          value={kit.background_color}
          readOnly={readOnly}
          onChange={(c) => c && set({ background_color: c })}
        />
        <Field label="Font" name="kit-font">
          <select
            id="kit-font"
            value={kit.font}
            disabled={readOnly}
            onChange={(e) => set({ font: e.target.value as FontKey })}
          >
            {(Object.keys(FONTS) as FontKey[]).map((f) => (
              <option key={f} value={f} style={{ fontFamily: FONT_STACKS[f] }}>
                {FONTS[f]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className="small muted">
        Changes apply to new templates. Existing templates keep their colours; the logo block and footer
        always use the current kit. <Link href="/settings/brands">Edit the footer and address</Link>.
      </p>
      {!readOnly && (
        <button className="btn btn-primary" disabled={save.pending}>
          Save brand kit
        </button>
      )}
    </form>
  );
}
