import { readFileSync } from "node:fs";
import { join } from "node:path";
import Link from "next/link";
import { notFound } from "next/navigation";
import { renderMarkdown } from "@/lib/markdown";

const DOCS = {
  terms: "Terms of Service",
  privacy: "Privacy Policy",
  dpa: "Data Processing Agreement",
} as const;
type Doc = keyof typeof DOCS;

export const dynamicParams = false;
export function generateStaticParams() {
  return Object.keys(DOCS).map((doc) => ({ doc }));
}

export async function generateMetadata({ params }: { params: Promise<{ doc: string }> }) {
  const { doc } = await params;
  return { title: `${DOCS[doc as Doc] ?? "Legal"} · VEYRA Marketing` };
}

/**
 * The public legal documents (launch readiness, Legal C), linked from sign-up, onboarding and the
 * app. They are drafts until a lawyer approves them, and every page says so.
 */
export default async function LegalPage({ params }: { params: Promise<{ doc: string }> }) {
  const { doc } = await params;
  if (!(doc in DOCS)) notFound();
  const source = readFileSync(join(process.cwd(), "src/content/legal", `${doc}.md`), "utf8");
  return (
    <main className="legal-page">
      <div className="alert alert-warning" role="note">
        Draft for legal review. This document has not yet been approved by a lawyer.
      </div>
      <article>{renderMarkdown(source)}</article>
      <nav className="row small" aria-label="Legal documents">
        {(Object.keys(DOCS) as Doc[]).map((d) => (
          <Link key={d} href={`/legal/${d}`}>
            {DOCS[d]}
          </Link>
        ))}
      </nav>
    </main>
  );
}
