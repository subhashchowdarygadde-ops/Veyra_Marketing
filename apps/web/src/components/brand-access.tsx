"use client";

import type { Brand } from "@/lib/api";

/** Choose all brands, or specific brands (ADR-0012). Owners and admins always get all brands. */
export function BrandAccessPicker({
  brands,
  value,
  onChange,
  forceAll,
}: {
  brands: Brand[];
  value: { brand_access: "all" | "selected"; brand_ids: string[] };
  onChange: (v: { brand_access: "all" | "selected"; brand_ids: string[] }) => void;
  forceAll?: boolean;
}) {
  const selected = !forceAll && value.brand_access === "selected";
  return (
    <fieldset style={{ border: 0, padding: 0, margin: "0 0 16px" }}>
      <legend style={{ fontWeight: 500, marginBottom: 4 }}>Brand access</legend>
      <div className="checks">
        <label>
          <input
            type="radio"
            checked={!selected}
            onChange={() => onChange({ brand_access: "all", brand_ids: [] })}
          />{" "}
          All brands, including new ones
        </label>
        <label>
          <input
            type="radio"
            disabled={forceAll}
            checked={selected}
            onChange={() => onChange({ brand_access: "selected", brand_ids: value.brand_ids })}
          />{" "}
          Only selected brands
        </label>
      </div>
      {forceAll && <p className="small muted">Owners and admins always have access to all brands.</p>}
      {selected && (
        <div className="checks" style={{ marginTop: 8 }}>
          {brands.map((b) => (
            <label key={b.id}>
              <input
                type="checkbox"
                checked={value.brand_ids.includes(b.id)}
                onChange={(e) =>
                  onChange({
                    brand_access: "selected",
                    brand_ids: e.target.checked
                      ? [...value.brand_ids, b.id]
                      : value.brand_ids.filter((x) => x !== b.id),
                  })
                }
              />
              {b.name}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
