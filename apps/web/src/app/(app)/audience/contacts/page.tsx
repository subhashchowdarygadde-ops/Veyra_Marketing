"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { MarketingBadge } from "@/components/audience";
import { DateTime, EmptyState, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import {
  ApiError,
  LIFECYCLE_STAGES,
  api,
  del,
  get,
  lifecycleLabel,
  post,
  type Contact,
  type ContactList,
  type ContactView,
  type Segment,
  type Tag,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const FILTER_KEYS = ["q", "lifecycle_stage", "tag_id", "list_id", "segment_id"] as const;
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>;

function ContactsScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const { permissions } = useSession();
  const canWrite = permissions.has("contacts.write");
  const filters: Filters = Object.fromEntries(
    FILTER_KEYS.map((k) => [k, params.get(k) ?? ""]).filter(([, v]) => v),
  );
  const query = new URLSearchParams(filters).toString();

  const [items, setItems] = useState<Contact[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<{ n: number; capped: boolean } | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState(filters.q ?? "");
  const tags = useLoad(() => get<Tag[]>("/tags"));
  const lists = useLoad(() => get<ContactList[]>("/lists"));
  const segments = useLoad(() =>
    permissions.has("segments.read") ? get<Segment[]>("/segments") : Promise.resolve([] as Segment[]),
  );
  const views = useLoad(() => get<ContactView[]>("/contact-views"));
  const action = useAction();
  const [notice, setNotice] = useState<string | null>(null);

  async function load(after: string | null) {
    try {
      const res = await api<Contact[]>(
        "GET",
        `/contacts?limit=50${query ? `&${query}` : ""}${after ? `&cursor=${after}` : ""}`,
      );
      setItems((prev) => (after ? [...prev, ...res.data] : res.data));
      setCursor((res.meta.next_cursor as string | null) ?? null);
      setTotal({ n: res.meta.total as number, capped: Boolean(res.meta.total_capped) });
      setLoadError(null);
    } catch (e) {
      setLoadError(e);
    }
  }

  useEffect(() => {
    setSelected(new Set());
    setSearch(filters.q ?? "");
    void load(null);
  }, [query]);

  function setFilter(key: keyof Filters, value: string) {
    const next = new URLSearchParams(filters);
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`/audience/contacts${next.size ? `?${next}` : ""}`);
  }

  function applyView(id: string) {
    const view = views.data?.find((v) => v.id === id);
    if (!view) return;
    const next = new URLSearchParams(
      Object.entries(view.filters).filter(([k, v]) => FILTER_KEYS.includes(k as never) && v) as [
        string,
        string,
      ][],
    );
    router.replace(`/audience/contacts${next.size ? `?${next}` : ""}`);
  }

  // ----- add contact -----
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ email: "", phone: "", first_name: "", last_name: "", company_name: "" });
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};

  async function create(e: FormEvent) {
    e.preventDefault();
    const body = Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim()));
    const created = await action.run(() => post<Contact>("/contacts", body));
    if (created) router.push(`/audience/contacts/${created.id}`);
  }

  // ----- saved views -----
  const [viewName, setViewName] = useState("");
  async function saveView(e: FormEvent) {
    e.preventDefault();
    if (await action.run(() => post("/contact-views", { name: viewName, filters }))) {
      setViewName("");
      setNotice(`Saved view "${viewName}".`);
      await views.reload();
    }
  }

  // ----- bulk -----
  const [bulkTag, setBulkTag] = useState("");
  const [bulkList, setBulkList] = useState("");
  async function bulk(body: Record<string, string[]>) {
    const res = await action.run(() =>
      post<{ tags_added: number; list_memberships_added: number }>("/contacts/bulk", {
        contact_ids: [...selected],
        ...body,
      }),
    );
    if (res) {
      setNotice(
        body.add_tag_ids
          ? `Tagged ${res.tags_added} contact${res.tags_added === 1 ? "" : "s"}.`
          : `Added ${res.list_memberships_added} contact${res.list_memberships_added === 1 ? "" : "s"} to the list.`,
      );
      await Promise.all([tags.reload(), lists.reload()]);
    }
  }

  const allSelected = items.length > 0 && items.every((c) => selected.has(c.id));

  return (
    <>
      <PageHeader
        title="Contacts"
        description="Everyone your organization can reach. Contacts are shared by all brands; consent decides who may receive marketing."
        actions={
          canWrite && (
            <button className="btn btn-primary" onClick={() => setAdding((v) => !v)}>
              {adding ? "Close" : "Add contact"}
            </button>
          )
        }
      />
      <ErrorAlert error={loadError ?? action.error} />
      {notice && <Notice>{notice}</Notice>}

      {adding && (
        <form className="section" onSubmit={create} aria-label="Add contact">
          <div className="grid-2">
            <Field label="Email" name="c-email" error={fields.email}>
              <input
                id="c-email"
                type="email"
                maxLength={254}
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </Field>
            <Field
              label="Phone"
              name="c-phone"
              error={fields.phone}
              hint="With country code, for example +91 98765 43210"
            >
              <input
                id="c-phone"
                type="tel"
                maxLength={32}
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </Field>
            <Field label="First name" name="c-first" error={fields.first_name}>
              <input
                id="c-first"
                maxLength={100}
                value={form.first_name}
                onChange={(e) => setForm({ ...form, first_name: e.target.value })}
              />
            </Field>
            <Field label="Last name" name="c-last" error={fields.last_name}>
              <input
                id="c-last"
                maxLength={100}
                value={form.last_name}
                onChange={(e) => setForm({ ...form, last_name: e.target.value })}
              />
            </Field>
            <Field label="Company" name="c-company" error={fields.company_name}>
              <input
                id="c-company"
                maxLength={200}
                value={form.company_name}
                onChange={(e) => setForm({ ...form, company_name: e.target.value })}
              />
            </Field>
          </div>
          <p className="small muted">
            New contacts have no marketing consent. Record consent on the contact once they have given it.
          </p>
          <button className="btn btn-primary" type="submit" disabled={action.pending}>
            Create contact
          </button>
        </form>
      )}

      <div className="section">
        <div className="row" style={{ flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              setFilter("q", search.trim());
            }}
          >
            <input
              aria-label="Search contacts"
              placeholder="Name, email, company or phone"
              value={search}
              maxLength={200}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button className="btn btn-sm" type="submit">
              Search
            </button>
          </form>
          <select
            aria-label="Lifecycle stage"
            value={filters.lifecycle_stage ?? ""}
            onChange={(e) => setFilter("lifecycle_stage", e.target.value)}
          >
            <option value="">All stages</option>
            {LIFECYCLE_STAGES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Tag"
            value={filters.tag_id ?? ""}
            onChange={(e) => setFilter("tag_id", e.target.value)}
          >
            <option value="">All tags</option>
            {tags.data?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select
            aria-label="List"
            value={filters.list_id ?? ""}
            onChange={(e) => setFilter("list_id", e.target.value)}
          >
            <option value="">All lists</option>
            {lists.data?.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          {segments.data && segments.data.length > 0 && (
            <select
              aria-label="Segment"
              value={filters.segment_id ?? ""}
              onChange={(e) => setFilter("segment_id", e.target.value)}
            >
              <option value="">All segments</option>
              {segments.data.map((sg) => (
                <option key={sg.id} value={sg.id}>
                  {sg.name}
                </option>
              ))}
            </select>
          )}
          {query && (
            <button className="btn btn-sm btn-ghost" onClick={() => router.replace("/audience/contacts")}>
              Clear filters
            </button>
          )}
          {views.data && views.data.length > 0 && (
            <select aria-label="Saved views" value="" onChange={(e) => applyView(e.target.value)}>
              <option value="">Saved views…</option>
              {views.data.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                  {v.shared ? " (shared)" : ""}
                </option>
              ))}
            </select>
          )}
        </div>
        {query && (
          <form className="row small" onSubmit={saveView} style={{ marginBottom: 12 }}>
            <input
              aria-label="View name"
              placeholder="Name this view"
              maxLength={80}
              value={viewName}
              onChange={(e) => setViewName(e.target.value)}
            />
            <button className="btn btn-sm" type="submit" disabled={!viewName.trim() || action.pending}>
              Save view
            </button>
          </form>
        )}

        {total && (
          <p className="small muted" aria-live="polite">
            {total.capped ? "More than 10,000" : total.n.toLocaleString()} contact{total.n === 1 ? "" : "s"}
          </p>
        )}

        {canWrite && selected.size > 0 && (
          <div className="row small" style={{ gap: 8, margin: "8px 0" }} aria-label="Bulk actions">
            <strong>{selected.size} selected</strong>
            <select aria-label="Tag to add" value={bulkTag} onChange={(e) => setBulkTag(e.target.value)}>
              <option value="">Add tag…</option>
              {tags.data?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <button
              className="btn btn-sm"
              disabled={!bulkTag || action.pending}
              onClick={() => void bulk({ add_tag_ids: [bulkTag] })}
            >
              Apply tag
            </button>
            {permissions.has("lists.write") && (
              <>
                <select
                  aria-label="List to add to"
                  value={bulkList}
                  onChange={(e) => setBulkList(e.target.value)}
                >
                  <option value="">Add to list…</option>
                  {lists.data?.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
                <button
                  className="btn btn-sm"
                  disabled={!bulkList || action.pending}
                  onClick={() => void bulk({ add_list_ids: [bulkList] })}
                >
                  Add to list
                </button>
              </>
            )}
          </div>
        )}

        {items.length === 0 && !loadError ? (
          <EmptyState title={query ? "No contacts match" : "No contacts yet"}>
            {query
              ? "Try other filters."
              : canWrite
                ? "Add your first contact. CSV import arrives in the next release."
                : "Contacts appear here once your team adds them."}
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                {canWrite && (
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Select all shown contacts"
                      checked={allSelected}
                      onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((c) => c.id)))}
                    />
                  </th>
                )}
                <th>Name</th>
                <th>Email</th>
                <th>Phone</th>
                <th>Stage</th>
                <th>Email marketing</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id}>
                  {canWrite && (
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Select ${c.name ?? c.email ?? c.phone ?? "contact"}`}
                        checked={selected.has(c.id)}
                        onChange={() => {
                          const next = new Set(selected);
                          if (next.has(c.id)) next.delete(c.id);
                          else next.add(c.id);
                          setSelected(next);
                        }}
                      />
                    </td>
                  )}
                  <td>
                    <Link href={`/audience/contacts/${c.id}`}>
                      {c.name ?? c.email ?? c.phone ?? c.external_id}
                    </Link>
                    {c.company_name && <div className="small muted">{c.company_name}</div>}
                  </td>
                  <td>{c.email ?? <span className="muted">—</span>}</td>
                  <td>{c.phone ?? <span className="muted">—</span>}</td>
                  <td>{lifecycleLabel(c.lifecycle_stage)}</td>
                  <td>
                    <MarketingBadge state={c.marketing?.email} />
                  </td>
                  <td>
                    <DateTime value={c.created_at} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {cursor && (
          <button className="btn" style={{ marginTop: 12 }} onClick={() => void load(cursor)}>
            Load more
          </button>
        )}
      </div>
      {views.data?.some((v) => v.mine) && (
        <div className="section small">
          <strong>Your saved views:</strong>{" "}
          {views.data
            .filter((v) => v.mine)
            .map((v) => (
              <span key={v.id} className="row" style={{ display: "inline-flex", gap: 4, marginRight: 12 }}>
                <button className="btn btn-sm btn-ghost" onClick={() => applyView(v.id)}>
                  {v.name}
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  aria-label={`Delete view ${v.name}`}
                  onClick={async () => {
                    if (await action.run(() => del(`/contact-views/${v.id}`))) await views.reload();
                  }}
                >
                  ×
                </button>
              </span>
            ))}
        </div>
      )}
    </>
  );
}

export default function ContactsPage() {
  return (
    <Suspense>
      <ContactsScreen />
    </Suspense>
  );
}
