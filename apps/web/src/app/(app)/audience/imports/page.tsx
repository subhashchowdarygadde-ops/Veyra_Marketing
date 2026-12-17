"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ImportStatusBadge } from "@/components/audience";
import { DateTime, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { get, post, uploadFile, type ContactImport } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function ImportsPage() {
  const { permissions } = useSession();
  const router = useRouter();
  const canImport = permissions.has("contacts.import");
  const imports = useLoad(
    () => (canImport ? get<ContactImport[]>("/imports") : Promise.resolve([])),
    [canImport],
  );
  const action = useAction();
  const [file, setFile] = useState<File | null>(null);

  async function upload(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    const created = await action.run(async () => {
      const fileId = await uploadFile(file, "import");
      return post<ContactImport>("/imports", { file_id: fileId });
    });
    if (created) {
      // The first rows are shown next to the mapping; they are not stored on the server.
      sessionStorage.setItem(`import-preview:${created.id}`, JSON.stringify(created.preview ?? []));
      router.push(`/audience/imports/${created.id}`);
    }
  }

  if (!canImport)
    return (
      <>
        <PageHeader title="Imports" />
        <EmptyState title="You can't import contacts">Ask an admin for the import permission.</EmptyState>
      </>
    );

  return (
    <>
      <PageHeader
        title="Imports"
        description="Add or update contacts from a CSV file. Existing contacts are matched by email, phone or external id, so nobody is added twice."
      />
      <ErrorAlert error={imports.error ?? action.error} />
      <form className="section" onSubmit={upload} aria-label="New import">
        <Field
          label="CSV file"
          name="import-file"
          hint="UTF-8, first row with column names, up to 1,000,000 rows. Comma, semicolon, tab or pipe separated."
        >
          <input
            id="import-file"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={!file || action.pending}>
          {action.pending ? "Uploading…" : "Upload and map columns"}
        </button>
      </form>
      <div className="section">
        {imports.data?.length === 0 ? (
          <EmptyState title="No imports yet">Your imports and their results appear here.</EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>File</th>
                <th>Status</th>
                <th>Rows</th>
                <th>Created</th>
                <th>Updated</th>
                <th>Failed</th>
                <th>Started</th>
              </tr>
            </thead>
            <tbody>
              {imports.data?.map((i) => (
                <tr key={i.id}>
                  <td>
                    <Link href={`/audience/imports/${i.id}`}>{i.filename}</Link>
                  </td>
                  <td>
                    <ImportStatusBadge status={i.status} />
                  </td>
                  <td>{i.total_rows.toLocaleString()}</td>
                  <td>{i.created_count.toLocaleString()}</td>
                  <td>{i.updated_count.toLocaleString()}</td>
                  <td>{i.failed_count.toLocaleString()}</td>
                  <td>
                    <DateTime value={i.created_at} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
