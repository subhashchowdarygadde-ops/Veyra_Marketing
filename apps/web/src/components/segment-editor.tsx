"use client";

import { useState, type FormEvent } from "react";
import { SegmentBuilder, emptyRules, type BuilderData } from "@/components/segment-builder";
import { ErrorAlert, Field } from "@/components/ui";
import {
  ApiError,
  get,
  patch,
  post,
  type Brand,
  type ContactList,
  type CustomField,
  type Segment,
  type SegmentEstimate,
  type SegmentGroup,
  type Tag,
  type Topic,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

/** What the rule builder offers: the organization's fields, tags, lists and topics. */
export function useBuilderData() {
  return useLoad(async (): Promise<BuilderData & { brands: Brand[] }> => {
    const [customFields, tags, lists, topics, brands] = await Promise.all([
      get<CustomField[]>("/custom-fields"),
      get<Tag[]>("/tags"),
      get<ContactList[]>("/lists"),
      get<Topic[]>("/subscription-topics"),
      get<Brand[]>("/brands"),
    ]);
    return { customFields, tags, lists, topics, brands };
  });
}

/** Name, brand and rules of a new or existing segment, with a live estimate before saving. */
export function SegmentEditor({
  segment,
  onSaved,
  onCancel,
}: {
  segment?: Segment;
  onSaved: (s: Segment) => void;
  onCancel?: () => void;
}) {
  const { allBrands } = useSession();
  const builder = useBuilderData();
  const action = useAction();
  const estimating = useAction();
  const [name, setName] = useState(segment?.name ?? "");
  const [description, setDescription] = useState(segment?.description ?? "");
  const [brandId, setBrandId] = useState<string>(segment?.brand_id ?? "");
  const [rules, setRules] = useState<SegmentGroup>(segment?.rules ?? emptyRules());
  const [estimate, setEstimate] = useState<SegmentEstimate | null>(null);
  const err = action.error ?? estimating.error;
  const fieldErrors = err instanceof ApiError ? err.fieldErrors() : {};
  const brands = builder.data?.brands ?? [];
  const brand_id = segment ? segment.brand_id : brandId || (allBrands ? null : (brands[0]?.id ?? null));

  function change(r: SegmentGroup) {
    setRules(r);
    setEstimate(null);
  }

  async function count() {
    const e = await estimating.run(() => post<SegmentEstimate>("/segments/estimate", { rules, brand_id }));
    if (e) setEstimate(e);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const saved = await action.run(() =>
      segment
        ? patch<Segment>(`/segments/${segment.id}`, {
            name,
            description: description || null,
            rules,
            version: segment.version,
          })
        : post<Segment>("/segments", { name, description: description || null, brand_id, rules }),
    );
    if (saved) onSaved(saved);
  }

  return (
    <form className="section" onSubmit={save} aria-label={segment ? "Edit segment" : "New segment"}>
      <ErrorAlert error={builder.error ?? err} />
      <div className="grid-2">
        <Field label="Segment name" name="segment-name" error={fieldErrors.name}>
          <input
            id="segment-name"
            required
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Brand"
          name="segment-brand"
          error={fieldErrors.brand_id}
          hint={segment ? "The brand of a segment cannot change." : undefined}
        >
          <select
            id="segment-brand"
            value={segment ? (segment.brand_id ?? "") : brandId}
            disabled={Boolean(segment)}
            onChange={(e) => setBrandId(e.target.value)}
          >
            {(allBrands || segment?.brand_id === null) && <option value="">All brands (shared)</option>}
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Description" name="segment-description">
        <input
          id="segment-description"
          maxLength={1000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      {builder.data && (
        <SegmentBuilder
          value={rules}
          onChange={change}
          data={builder.data}
          errors={fieldErrors}
          disabled={action.pending}
        />
      )}
      <div className="row" style={{ marginTop: 16 }}>
        <button type="button" className="btn" onClick={() => void count()} disabled={estimating.pending}>
          {estimating.pending ? "Counting…" : "Count matching contacts"}
        </button>
        {estimate && (
          <span role="status">
            <strong>{estimate.count.toLocaleString()}</strong>{" "}
            {estimate.count === 1 ? "contact matches" : "contacts match"} right now
          </span>
        )}
      </div>
      {estimate && estimate.sample.length > 0 && (
        <table className="table" aria-label="Sample of matching contacts">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Phone</th>
            </tr>
          </thead>
          <tbody>
            {estimate.sample.map((p) => (
              <tr key={p.id}>
                <td>{p.name ?? <span className="muted">—</span>}</td>
                <td>{p.email ?? <span className="muted">—</span>}</td>
                <td>{p.phone ?? <span className="muted">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row" style={{ marginTop: 16 }}>
        <button className="btn btn-primary" type="submit" disabled={action.pending || !name.trim()}>
          {segment ? "Save changes" : "Create segment"}
        </button>
        {onCancel && (
          <button className="btn" type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
