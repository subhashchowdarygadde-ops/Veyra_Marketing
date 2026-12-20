import type { Metadata } from "next";
import { headers } from "next/headers";
import { PageForms } from "@/components/page-forms";
import type { PublicLandingPage } from "@/lib/api";

/**
 * Server-side helpers shared by the two public routes of a landing page: the platform address
 * (/p/{org}/{slug}) and a verified custom domain (/d/{host}/{slug}, reached through src/proxy.ts).
 */
export async function loadPublicPage(apiPath: string): Promise<PublicLandingPage | null> {
  const base = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
  const h = await headers();
  const forwarded = h.get("x-forwarded-for");
  const res = await fetch(new URL(`/api/v1${apiPath}`, base), {
    cache: "no-store",
    headers: {
      accept: "application/json",
      ...(forwarded ? { "x-forwarded-for": forwarded } : {}),
      ...(h.get("user-agent") ? { "user-agent": h.get("user-agent")! } : {}),
    },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The page could not be loaded (${res.status})`);
  return ((await res.json()) as { data: PublicLandingPage }).data;
}

export function pageMetadata(page: PublicLandingPage | null): Metadata {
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

/** The page's HTML was rendered and sanitised by the API at publish; forms are a client island. */
export function LandingPageBody({ page, slug }: { page: PublicLandingPage; slug: string }) {
  return (
    <main className="landing-page">
      <div dangerouslySetInnerHTML={{ __html: page.html }} />
      <PageForms
        keys={page.forms}
        pageId={page.id}
        viewPath={`/public/pages/${encodeURIComponent(page.org)}/${encodeURIComponent(slug)}/view`}
      />
    </main>
  );
}
