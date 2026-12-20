import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PageForms } from "@/components/page-forms";
import type { PublicLandingPage } from "@/lib/api";

/**
 * A published landing page (LP-01), rendered on the server so search engines and link previews see
 * its content and tags. The HTML was rendered and sanitised by the API when the page was published;
 * forms are filled in by a small client island.
 */
export const dynamic = "force-dynamic";

type Params = Promise<{ org: string; slug: string }>;

const load = cache(async (org: string, slug: string): Promise<PublicLandingPage | null> => {
  const base = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
  const h = await headers();
  const forwarded = h.get("x-forwarded-for");
  const res = await fetch(
    new URL(`/api/v1/public/pages/${encodeURIComponent(org)}/${encodeURIComponent(slug)}`, base),
    {
      cache: "no-store",
      headers: {
        accept: "application/json",
        ...(forwarded ? { "x-forwarded-for": forwarded } : {}),
        ...(h.get("user-agent") ? { "user-agent": h.get("user-agent")! } : {}),
      },
    },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The page could not be loaded (${res.status})`);
  return ((await res.json()) as { data: PublicLandingPage }).data;
});

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { org, slug } = await params;
  const page = await load(org, slug);
  if (!page) return { title: { absolute: "Page not found" }, robots: { index: false } };
  return {
    title: { absolute: page.title },
    description: page.description || undefined,
    alternates: { canonical: page.canonical_url ?? page.url },
    robots: page.noindex ? { index: false, follow: false } : { index: true, follow: true },
    openGraph: {
      type: "website",
      title: page.title,
      description: page.description || undefined,
      url: page.url,
      siteName: page.brand_name,
      ...(page.og_image_url ? { images: [{ url: page.og_image_url }] } : {}),
    },
    twitter: {
      card: page.og_image_url ? "summary_large_image" : "summary",
      title: page.title,
      description: page.description || undefined,
    },
  };
}

export default async function LandingPageView({ params }: { params: Params }) {
  const { org, slug } = await params;
  const page = await load(org, slug);
  if (!page) notFound();
  return (
    <main className="landing-page">
      <div dangerouslySetInnerHTML={{ __html: page.html }} />
      <PageForms
        keys={page.forms}
        pageId={page.id}
        viewPath={`/public/pages/${encodeURIComponent(org)}/${encodeURIComponent(slug)}/view`}
      />
    </main>
  );
}
