"use client";

import { EmptyState, ErrorAlert, PageHeader } from "@/components/ui";
import { del, get, type Brand, type SavedSection } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const BLOCK_NAMES: Record<string, string> = {
  heading: "heading",
  text: "text",
  button: "button",
  image: "image",
  logo: "logo",
  divider: "divider",
  spacer: "spacer",
  html: "custom HTML",
  footer: "footer",
};

export default function SavedSectionsPage() {
  const { permissions } = useSession();
  const sections = useLoad(() => get<SavedSection[]>("/saved-sections"));
  const brands = useLoad(() => get<Brand[]>("/brands"));
  const remove = useAction();
  const brandName = (id: string) => brands.data?.find((b) => b.id === id)?.name ?? "—";

  return (
    <>
      <PageHeader
        title="Saved sections"
        description="Sections saved from the email editor, to reuse in other emails of the same brand. Save one from a section's panel in the editor."
      />
      <ErrorAlert error={sections.error ?? remove.error} />
      <div className="section">
        {sections.data?.length === 0 ? (
          <EmptyState title="No saved sections yet">
            In the email editor, select a section and use Save section. It then appears in the editor&apos;s
            palette for every template of that brand.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Brand</th>
                <th>Contains</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sections.data?.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>{brandName(s.brand_id)}</td>
                  <td className="small">
                    {s.section.columns.length > 1 ? `${s.section.columns.length} columns: ` : ""}
                    {s.section.columns
                      .flatMap((c) => c.blocks.map((b) => BLOCK_NAMES[b.type] ?? b.type))
                      .join(", ") || "Empty"}
                  </td>
                  <td className="actions">
                    {permissions.has("content.write") && (
                      <button
                        className="btn btn-ghost btn-sm"
                        disabled={remove.pending}
                        onClick={() =>
                          void remove
                            .run(() => del(`/saved-sections/${s.id}`))
                            .then((ok) => ok && void sections.reload())
                        }
                      >
                        Delete
                      </button>
                    )}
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
