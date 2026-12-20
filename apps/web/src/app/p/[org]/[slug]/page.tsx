import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { LandingPageBody, loadPublicPage, pageMetadata } from "@/lib/landing-page";

/**
 * A published landing page (LP-01) at the platform address, rendered on the server so search
 * engines and link previews see its content and tags.
 */
export const dynamic = "force-dynamic";

type Params = Promise<{ org: string; slug: string }>;

const load = cache((org: string, slug: string) =>
  loadPublicPage(`/public/pages/${encodeURIComponent(org)}/${encodeURIComponent(slug)}`),
);

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { org, slug } = await params;
  return pageMetadata(await load(org, slug));
}

export default async function LandingPageView({ params }: { params: Params }) {
  const { org, slug } = await params;
  const page = await load(org, slug);
  if (!page) notFound();
  return <LandingPageBody page={page} slug={slug} />;
}
