import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { LandingPageBody, loadPublicPage, pageMetadata } from "@/lib/landing-page";

/**
 * A published landing page on a verified custom domain (5c). Visitors never see this path: the
 * proxy (src/proxy.ts) rewrites https://{host}/{slug} here, and refuses it on the app's own hosts.
 */
export const dynamic = "force-dynamic";

type Params = Promise<{ host: string; slug: string }>;

const load = cache((host: string, slug: string) =>
  loadPublicPage(`/public/hosts/${encodeURIComponent(host)}/pages/${encodeURIComponent(slug)}`),
);

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { host, slug } = await params;
  return pageMetadata(await load(host, slug));
}

export default async function DomainPageView({ params }: { params: Params }) {
  const { host, slug } = await params;
  const page = await load(host, slug);
  if (!page) notFound();
  return <LandingPageBody page={page} slug={slug} />;
}
