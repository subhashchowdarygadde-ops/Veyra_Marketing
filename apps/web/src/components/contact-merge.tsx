"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { DateTime, ErrorAlert, Notice } from "./ui";
import { get, post, type Contact, type ContactExport, type ContactMerge } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const label = (c: Contact) =>
  [c.name, c.email ?? c.phone ?? c.external_id].filter(Boolean).join(" · ") || c.id;

/**
 * Merging duplicates into this contact, the merge history with undo, and the data access export.
 * Only shown to people with the matching permissions.
 */
export function ContactMaintenance({
  contactId,
  onChanged,
}: {
  contactId: string;
  onChanged: () => Promise<void>;
}) {
  const { permissions } = useSession();
  const canMerge = permissions.has("contacts.merge");
  const canExportData = permissions.has("compliance.manage");
  const merges = useLoad(() => get<ContactMerge[]>(`/contacts/${contactId}/merges`), [contactId]);
  const action = useAction();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Contact[] | null>(null);
  const [picked, setPicked] = useState<Contact[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

  async function search(e: FormEvent) {
    e.preventDefault();
    const found = await action.run(() => get<Contact[]>(`/contacts?limit=10&q=${encodeURIComponent(q)}`));
    if (found) setResults(found.filter((c) => c.id !== contactId));
  }

  async function merge() {
    if (
      !window.confirm(
        `Merge ${picked.length} contact(s) into this one? Their identifiers, tags, lists and consent move here and they are removed. You can undo this for 30 days while this contact is unchanged.`,
      )
    )
      return;
    if (
      await action.run(() => post(`/contacts/${contactId}/merge`, { contact_ids: picked.map((p) => p.id) }))
    ) {
      setPicked([]);
      setResults(null);
      setQ("");
      setNotice("Contacts merged.");
      await Promise.all([merges.reload(), onChanged()]);
    }
  }

  async function undo(mergeId: string) {
    if (await action.run(() => post(`/merges/${mergeId}/undo`))) {
      setNotice("Merge undone. The merged contacts are back.");
      await Promise.all([merges.reload(), onChanged()]);
    }
  }

  async function exportData() {
    if (await action.run(() => post<ContactExport>(`/contacts/${contactId}/data-export`)))
      setNotice("The data access export is being prepared. Download it from Audience › Exports.");
  }

  if (!canMerge && !canExportData) return null;
  return (
    <section className="section" aria-label="Duplicates and data requests">
      <ErrorAlert error={action.error ?? merges.error} />
      {notice && (
        <Notice>
          {notice} {notice.includes("Exports") && <Link href="/audience/exports">Open exports</Link>}
        </Notice>
      )}
      {canMerge && (
        <>
          <h2>Merge duplicates</h2>
          <p className="small muted">
            Find other records of the same person. This contact keeps its values and fills empty ones from the
            duplicates; an opt-out on any of them stays an opt-out.
          </p>
          <form className="row" onSubmit={search}>
            <input
              aria-label="Find duplicates"
              placeholder="Name, email or phone"
              maxLength={200}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <button className="btn btn-sm" type="submit" disabled={!q.trim() || action.pending}>
              Search
            </button>
          </form>
          {results && (
            <ul className="small">
              {results.length === 0 && <li className="muted">No other contacts found.</li>}
              {results.map((r) => (
                <li key={r.id}>
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={picked.some((p) => p.id === r.id)}
                      onChange={(e) =>
                        setPicked(
                          e.target.checked
                            ? [...picked, r].slice(0, 10)
                            : picked.filter((p) => p.id !== r.id),
                        )
                      }
                    />{" "}
                    {label(r)}
                  </label>
                </li>
              ))}
            </ul>
          )}
          {picked.length > 0 && (
            <button className="btn btn-primary btn-sm" onClick={() => void merge()} disabled={action.pending}>
              Merge {picked.length} into this contact
            </button>
          )}
          {merges.data && merges.data.length > 0 && (
            <table className="table small" style={{ marginTop: 12 }}>
              <thead>
                <tr>
                  <th>Merged</th>
                  <th>Contacts</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {merges.data.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <DateTime value={m.created_at} />
                    </td>
                    <td>
                      {m.merged_ids.length}
                      {m.undone_at && <span className="muted"> · undone</span>}
                    </td>
                    <td className="actions">
                      {m.can_undo && (
                        <button
                          className="btn btn-sm"
                          onClick={() => void undo(m.id)}
                          disabled={action.pending}
                        >
                          Undo merge
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      {canExportData && (
        <>
          <h2>Data access request</h2>
          <p className="small muted">
            Everything VEYRA Marketing holds about this person, as a JSON file, to answer a request under
            GDPR, DPDP or similar laws.
          </p>
          <button className="btn btn-sm" onClick={() => void exportData()} disabled={action.pending}>
            Prepare data export
          </button>
        </>
      )}
    </section>
  );
}
