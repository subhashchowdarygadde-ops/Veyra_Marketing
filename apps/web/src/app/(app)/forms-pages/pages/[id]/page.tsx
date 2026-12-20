"use client";

import { resolveBrandKit } from "@veyra-marketing/content-model";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { EmailEditor, type EditorValue } from "@/components/email-editor";
import { PageStatusBadge } from "@/components/page-status";
import { Badge, DateTime, EmptyState, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import {
  ApiError,
  get,
  patch,
  post,
  uploadFile,
  type Brand,
  type ContentIssue,
  type LandingPage,
  type LandingPageReport,
  type LandingPageVersion,
  type PageDomain,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

interface Seo {
  name: string;
  slug: string;
  title: string;
  description: string;
  og_image_file_id: string | null;
  canonical_url: string;
  noindex: boolean;
  domain_id: string | null;
}

const seoOf = (p: LandingPage): Seo => ({
  name: p.name,
  slug: p.slug,
  title: p.title,
  description: p.description,
  og_image_file_id: p.og_image_file_id,
  canonical_url: p.canonical_url ?? "",
  noindex: p.noindex,
  domain_id: p.domain_id,
});

export default function LandingPageEditor() {
  const { id } = useParams<{ id: string }>();
  const { permissions, organization } = useSession();
  const loaded = useLoad(() => get<LandingPage>(`/landing-pages/${id}`), [id]);
  const [page, setPage] = useState<LandingPage | null>(null);
  const [value, setValue] = useState<EditorValue | null>(null);
  const [seo, setSeo] = useState<Seo | null>(null);
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<"content" | "settings" | "versions" | "analytics">("content");
  const domains = useLoad(() => get<PageDomain[]>("/page-domains"));
  const brand = useLoad(async () => (page ? get<Brand>(`/brands/${page.brand_id}`) : null), [page?.brand_id]);
  const save = useAction();
  const action = useAction();

  const accept = (p: LandingPage) => {
    setPage(p);
    setValue({ subject: "", preheader: "", document: p.document });
    setSeo(seoOf(p));
    setDirty(false);
  };
  useEffect(() => {
    if (loaded.data) accept(loaded.data);
  }, [loaded.data]);

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  if (loaded.error) return <ErrorAlert error={loaded.error} />;
  if (!page || !value || !seo) return <p className="small">Loading…</p>;

  const canWrite = permissions.has("forms.write");
  const readOnly = !canWrite || page.status === "archived";
  const kit = resolveBrandKit(brand.data?.kit);
  const stale = save.error instanceof ApiError && save.error.status === 409;
  const fieldErrors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const seoIssue = (path: string) => page.issues.find((i) => i.path === path)?.message;
  const live = page.status === "published";

  async function onSave() {
    if (!page || !value || !seo) return;
    const p = await save.run(() =>
      patch<LandingPage>(`/landing-pages/${page.id}`, {
        name: seo.name,
        slug: seo.slug,
        title: seo.title,
        description: seo.description,
        og_image_file_id: seo.og_image_file_id,
        canonical_url: seo.canonical_url.trim() || null,
        noindex: seo.noindex,
        domain_id: seo.domain_id,
        document: value.document,
        version: page.version,
      }),
    );
    if (p) {
      accept(p);
      setNotice("Saved.");
    }
  }

  async function run(path: string, message: string) {
    const p = await action.run(() => post<LandingPage>(`/landing-pages/${page!.id}/${path}`));
    if (p) {
      accept(p);
      setNotice(message);
    }
  }

  const setSeoField = <K extends keyof Seo>(k: K, v: Seo[K]) => {
    setSeo({ ...seo, [k]: v });
    setDirty(true);
  };

  return (
    <>
      <PageHeader
        title={page.name}
        description={brand.data ? `Brand: ${brand.data.name}` : undefined}
        actions={
          <>
            <PageStatusBadge page={page} />
            {page.issue_count > 0 && page.status !== "archived" && (
              <Badge kind="warning">
                {page.issue_count === 1 ? "1 to fix" : `${page.issue_count} to fix`}
              </Badge>
            )}
            {!readOnly && (
              <button className="btn" onClick={() => void onSave()} disabled={save.pending || !dirty}>
                {save.pending ? "Saving…" : dirty ? "Save" : "Saved"}
              </button>
            )}
            {!readOnly && (
              <button
                className="btn btn-primary"
                disabled={action.pending || dirty || page.issue_count > 0 || (live && !page.has_changes)}
                title={
                  dirty
                    ? "Save first"
                    : page.issue_count > 0
                      ? "Fix the issues first"
                      : live && !page.has_changes
                        ? "Nothing new to publish"
                        : undefined
                }
                onClick={() => void run("publish", "Published. Visitors now see this version.")}
              >
                {live ? "Publish changes" : "Publish"}
              </button>
            )}
            {live && (
              <a className="btn" href={page.public_url} target="_blank" rel="noreferrer">
                View live page
              </a>
            )}
            {canWrite && live && (
              <button
                className="btn btn-ghost"
                disabled={action.pending}
                onClick={() =>
                  void run("unpublish", "The page is offline. Publish it again to bring it back.")
                }
              >
                Take offline
              </button>
            )}
            {canWrite && (
              <button
                className="btn btn-ghost"
                disabled={action.pending || dirty}
                onClick={() =>
                  void run(
                    page.status === "archived" ? "restore" : "archive",
                    page.status === "archived" ? "Restored. Publish it to put it back online." : "Archived.",
                  )
                }
              >
                {page.status === "archived" ? "Restore" : "Archive"}
              </button>
            )}
          </>
        }
      />
      <p className="small">
        <Link href="/forms-pages/pages">← All landing pages</Link>
        {" · "}
        <span className="mono">{page.public_url}</span>
        {page.published_at && (
          <>
            {" · "}Version {page.published_version} published{" "}
            <DateTime value={page.published_at} timeZone={organization.time_zone} />
          </>
        )}
      </p>
      {stale && (
        <div className="alert alert-error" role="alert">
          Someone else saved this page since you opened it.{" "}
          <button className="link-button" onClick={() => void loaded.reload()}>
            Reload their version
          </button>{" "}
          (your unsaved changes will be lost).
        </div>
      )}
      {!stale && <ErrorAlert error={save.error ?? action.error ?? brand.error} />}
      {notice && !dirty && <Notice>{notice}</Notice>}

      <div className="tabs" role="tablist">
        {(["content", "settings", "versions", "analytics"] as const).map((t) => (
          <button key={t} className="tab" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {
              {
                content: "Content",
                settings: "Address and search",
                versions: "Versions",
                analytics: "Analytics",
              }[t]
            }
          </button>
        ))}
      </div>

      {tab === "content" && (
        <EmailEditor
          target="page"
          value={value}
          onChange={(v) => {
            setValue(v);
            setDirty(true);
          }}
          brandId={page.brand_id}
          kit={kit}
          issues={page.issues}
          readOnly={readOnly}
          preview={<PagePreview brandId={page.brand_id} value={value} />}
        />
      )}

      {tab === "settings" && (
        <div className="section stack" style={{ maxWidth: 640 }}>
          <Field label="Name" name="page-name" hint="Only your team sees this." error={fieldErrors.name}>
            <input
              id="page-name"
              value={seo.name}
              maxLength={120}
              disabled={readOnly}
              onChange={(e) => setSeoField("name", e.target.value)}
            />
          </Field>
          <Field
            label="Domain"
            name="page-domain"
            error={fieldErrors.domain_id}
            hint="Add your own domains under Forms & Pages › Domains."
          >
            <select
              id="page-domain"
              value={seo.domain_id ?? ""}
              disabled={readOnly}
              onChange={(e) => setSeoField("domain_id", e.target.value || null)}
            >
              <option value="">VEYRA pages address</option>
              {domains.data
                ?.filter((d) => d.status === "verified" || d.id === seo.domain_id)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.hostname}
                  </option>
                ))}
            </select>
          </Field>
          <Field
            label="Address"
            name="page-slug"
            error={fieldErrors.slug}
            hint={
              live
                ? "Changing the address of a live page breaks links people already have."
                : "Lower-case letters, digits and hyphens."
            }
          >
            <input
              id="page-slug"
              value={seo.slug}
              maxLength={64}
              disabled={readOnly}
              onChange={(e) => setSeoField("slug", e.target.value.toLowerCase())}
            />
          </Field>
          <Field
            label="Page title"
            name="page-title"
            error={fieldErrors.title ?? seoIssue("title")}
            hint="Shown in the browser tab and in search results. Up to 70 characters."
          >
            <input
              id="page-title"
              value={seo.title}
              maxLength={70}
              disabled={readOnly}
              onChange={(e) => setSeoField("title", e.target.value)}
            />
          </Field>
          <Field
            label="Description"
            name="page-description"
            error={fieldErrors.description}
            hint="Shown under the title in search results and when the link is shared. Up to 300 characters."
          >
            <textarea
              id="page-description"
              rows={3}
              value={seo.description}
              maxLength={300}
              disabled={readOnly}
              onChange={(e) => setSeoField("description", e.target.value)}
            />
          </Field>
          <ShareImage
            brandId={page.brand_id}
            fileId={seo.og_image_file_id}
            issue={seoIssue("og_image_file_id")}
            readOnly={readOnly}
            onChange={(v) => setSeoField("og_image_file_id", v)}
          />
          <Field
            label="Canonical address (optional)"
            name="page-canonical"
            error={fieldErrors.canonical_url}
            hint="Only if the same content lives at another https:// address that search engines should prefer."
          >
            <input
              id="page-canonical"
              value={seo.canonical_url}
              maxLength={2000}
              disabled={readOnly}
              onChange={(e) => setSeoField("canonical_url", e.target.value)}
            />
          </Field>
          <label className="row">
            <input
              type="checkbox"
              checked={seo.noindex}
              disabled={readOnly}
              onChange={(e) => setSeoField("noindex", e.target.checked)}
            />{" "}
            Ask search engines not to list this page
          </label>
          <p className="small muted">Changes here go live the next time you publish.</p>
        </div>
      )}

      {tab === "analytics" && <PageAnalytics pageId={page.id} />}

      {tab === "versions" && (
        <Versions
          pageId={page.id}
          readOnly={readOnly}
          timeZone={organization.time_zone}
          dirty={dirty}
          onRestored={(p) => {
            accept(p);
            setNotice("The version's content is back in the editor. Publish to make it live again.");
            setTab("content");
          }}
        />
      )}
    </>
  );
}

function ShareImage({
  brandId,
  fileId,
  issue,
  readOnly,
  onChange,
}: {
  brandId: string;
  fileId: string | null;
  issue?: string;
  readOnly: boolean;
  onChange: (id: string | null) => void;
}) {
  const upload = useAction();
  return (
    <Field
      label="Sharing image (optional)"
      name="page-og-image"
      error={issue}
      hint="Shown when the link is shared on social networks. 1200 × 630 pixels works best."
    >
      <div className="row">
        {fileId && (
          <img
            src={`/api/v1/files/${fileId}/content`}
            alt="Sharing image"
            style={{ width: 120, height: 63, objectFit: "cover", borderRadius: 4 }}
          />
        )}
        {!readOnly && (
          <input
            id="page-og-image"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            disabled={upload.pending}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload.run(() => uploadFile(f, "asset", brandId)).then((id) => id && onChange(id));
            }}
          />
        )}
        {fileId && !readOnly && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => onChange(null)}>
            Remove
          </button>
        )}
      </div>
      <ErrorAlert error={upload.error} />
    </Field>
  );
}

function PagePreview({ brandId, value }: { brandId: string; value: EditorValue }) {
  const [width, setWidth] = useState<"desktop" | "mobile">("desktop");
  const [result, setResult] = useState<{ html: string; issues: ContentIssue[] } | null>(null);
  const render = useAction();
  const refresh = () =>
    void render
      .run(() =>
        post<{ html: string; issues: ContentIssue[] }>("/landing-page-preview", {
          brand_id: brandId,
          document: value.document,
        }),
      )
      .then((r) => r && setResult(r));
  useEffect(refresh, []);
  // Forms are filled in on the live page; the preview marks where they go.
  const html = result?.html.replace(
    /<div class="vp-form"([^>]*)><\/div>/g,
    '<div class="vp-form"$1><p style="border:2px dashed #c7d2fe;padding:24px;border-radius:8px;text-align:center;color:#4f46e5;font:14px sans-serif">Your form appears here</p></div>',
  );
  return (
    <div className="preview-panel">
      <div className="row preview-controls">
        <div className="row" role="group" aria-label="Screen size">
          <button
            className="btn btn-sm"
            aria-pressed={width === "desktop"}
            onClick={() => setWidth("desktop")}
          >
            Desktop
          </button>
          <button className="btn btn-sm" aria-pressed={width === "mobile"} onClick={() => setWidth("mobile")}>
            Mobile
          </button>
        </div>
        <button className="btn btn-sm btn-primary" onClick={refresh} disabled={render.pending}>
          Refresh preview
        </button>
      </div>
      <ErrorAlert error={render.error} />
      {html && (
        <iframe
          title="Page preview"
          className="preview-frame"
          // No scripts, forms or navigation: the preview only displays the page.
          sandbox=""
          srcDoc={`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0">${html}</body></html>`}
          style={{ width: width === "mobile" ? 375 : "100%", minHeight: 600 }}
        />
      )}
      {!result && render.pending && <p className="small">Rendering…</p>}
    </div>
  );
}

function Versions({
  pageId,
  readOnly,
  timeZone,
  dirty,
  onRestored,
}: {
  pageId: string;
  readOnly: boolean;
  timeZone: string;
  dirty: boolean;
  onRestored: (p: LandingPage) => void;
}) {
  const versions = useLoad(() => get<LandingPageVersion[]>(`/landing-pages/${pageId}/versions`), [pageId]);
  const restore = useAction();
  return (
    <div className="section">
      <ErrorAlert error={versions.error ?? restore.error} />
      {versions.data?.length === 0 ? (
        <p className="muted">Nothing published yet. Each publish is kept here as a version.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Version</th>
              <th>Title</th>
              <th>Published</th>
              <th>By</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {versions.data?.map((v) => (
              <tr key={v.id}>
                <td>
                  v{v.number} {v.live && <Badge kind="success">Live</Badge>}
                </td>
                <td>{v.title}</td>
                <td>
                  <DateTime value={v.published_at} timeZone={timeZone} />
                </td>
                <td>{v.published_by_name ?? "—"}</td>
                <td>
                  {!readOnly && (
                    <button
                      className="btn btn-sm"
                      disabled={restore.pending || dirty}
                      title={dirty ? "Save or discard your changes first" : undefined}
                      onClick={() =>
                        void restore
                          .run(() => post<LandingPage>(`/landing-pages/${pageId}/versions/${v.id}/restore`))
                          .then((p) => p && onRestored(p))
                      }
                    >
                      Edit from this version
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const pct = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(1)}%`);

function PageAnalytics({ pageId }: { pageId: string }) {
  const [days, setDays] = useState(30);
  const report = useLoad(
    () => get<LandingPageReport>(`/landing-pages/${pageId}/report?days=${days}`),
    [pageId, days],
  );
  const r = report.data;
  return (
    <div className="section stack">
      <ErrorAlert error={report.error} />
      <label className="row small">
        Last{" "}
        <select aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={7}>7 days</option>
          <option value={30}>30 days</option>
          <option value={90}>90 days</option>
        </select>
      </label>
      <p className="small muted">
        Counted without cookies, so visitors don&apos;t need to accept anything: nothing is stored in their
        browser and no visitor is recognised from one day to the next.
      </p>
      {r && r.totals.views === 0 && r.totals.submissions === 0 && (
        <EmptyState title="No visits in this period">
          Visits show here once the page is live and people open it.
        </EmptyState>
      )}
      {r && (r.totals.views > 0 || r.totals.submissions > 0) && (
        <>
          <div className="kpis" data-testid="page-totals">
            {(
              [
                ["views", "Views", String(r.totals.views)],
                ["visitors", "Visitors", String(r.totals.visitors)],
                ["submissions", "Form submissions", String(r.totals.submissions)],
                ["conversion_rate", "Conversion", pct(r.totals.conversion_rate)],
              ] as const
            ).map(([k, label, value]) => (
              <div key={k} title={r.definitions[k]}>
                <span className="small muted">{label}</span>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
          <h3>Where visitors came from</h3>
          <table className="table" aria-label="Sources">
            <thead>
              <tr>
                <th>Source</th>
                <th>Views</th>
              </tr>
            </thead>
            <tbody>
              {r.sources.map((s) => (
                <tr key={s.source}>
                  <td>{s.source === "direct" ? "Direct or unknown" : s.source}</td>
                  <td>{s.views}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>By day</h3>
          <table className="table" aria-label="By day">
            <thead>
              <tr>
                <th>Day</th>
                <th>Views</th>
                <th>Visitors</th>
                <th>Form submissions</th>
              </tr>
            </thead>
            <tbody>
              {r.by_day
                .filter((d) => d.views > 0 || d.submissions > 0)
                .reverse()
                .map((d) => (
                  <tr key={d.day}>
                    <td>{d.day}</td>
                    <td>{d.views}</td>
                    <td>{d.visitors}</td>
                    <td>{d.submissions}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
