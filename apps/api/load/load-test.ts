/**
 * 1M-contact load test (Phase 2 exit criterion, PRODUCT_ROADMAP.md): imports contacts from one CSV
 * with consent, refreshes segments over them, and measures the API reads that the audience screens
 * make. Runs the real services against a fresh PostgreSQL database; HTTP goes through Fastify's
 * in-process injection, so the numbers are service and database time without network.
 *
 *   LOAD_CONTACTS=1000000 pnpm --filter @veyra-marketing/api run load-test
 *
 * Needs the same non-superuser owner role as the tests (docs/development/DEVELOPER_GUIDE.md). The
 * database named by LOAD_DATABASE_OWNER_URL (default veyra_marketing_load) is dropped and recreated.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { migrateUp, resetDatabase } from "@veyra-marketing/database/migrator";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config/env.js";
import { systemClock } from "../src/shared/clock.js";
import { createDb } from "../src/shared/db.js";

const N = Number(process.env.LOAD_CONTACTS ?? 1_000_000);
const SAMPLES = Number(process.env.LOAD_SAMPLES ?? 20);
const OWNER_URL =
  process.env.LOAD_DATABASE_OWNER_URL ??
  "postgres://veyra_marketing_owner:owner_dev@localhost:5432/veyra_marketing_load";
const APP_PASSWORD = "app_load";
const appUrl = (() => {
  const u = new URL(OWNER_URL);
  u.username = "veyra_marketing_app";
  u.password = APP_PASSWORD;
  return u.toString();
})();

const results: { step: string; value: string }[] = [];
const record = (step: string, value: string) => {
  results.push({ step, value });
  console.log(`${step}: ${value}`);
};
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now();
  const r = await fn();
  return [r, performance.now() - t];
}

// ---------------------------------------------------------------- data

const FIRST = [
  "Anita",
  "Ravi",
  "Meera",
  "Arjun",
  "Lena",
  "Jonas",
  "Sofia",
  "Lucas",
  "Aiko",
  "Omar",
  "Fatima",
  "Chen",
];
const LAST = [
  "Kumar",
  "Rao",
  "Iyer",
  "Pillai",
  "Müller",
  "Schmidt",
  "García",
  "Rossi",
  "Tanaka",
  "Haddad",
  "Wang",
  "Smith",
];
// Weighted like a global B2C list: many in India and Germany, a long tail elsewhere.
const COUNTRIES = [
  "IN",
  "IN",
  "IN",
  "IN",
  "DE",
  "DE",
  "US",
  "GB",
  "FR",
  "ES",
  "IT",
  "JP",
  "AE",
  "BR",
  "SG",
  "NL",
];
const PLANS = ["free", "free", "free", "basic", "basic", "pro", "enterprise"];

/** Deterministic pseudo-random numbers, so every run imports the same contacts. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function csv(n: number): string {
  const r = rng(42);
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)]!;
  const today = Date.now();
  const lines = ["email,first_name,last_name,country,plan,orders,signup_date,tags"];
  for (let i = 0; i < n; i++) {
    const tags = [r() < 0.05 ? "vip" : "", r() < 0.4 ? "newsletter" : ""].filter(Boolean).join(", ");
    const signup = new Date(today - Math.floor(r() * 730) * 86_400_000).toISOString().slice(0, 10);
    lines.push(
      `user${i}@load.test,${pick(FIRST)},${pick(LAST)},${pick(COUNTRIES)},${pick(PLANS)},${Math.floor(r() * r() * 50)},${signup},"${tags}"`,
    );
  }
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- client

type App = Awaited<ReturnType<typeof buildApp>>["app"];
class Client {
  cookies = new Map<string, string>();
  constructor(private readonly app: App) {}
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { ...headers };
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const csrf = this.cookies.get("vm_csrf");
    if (csrf && method !== "GET") h["x-csrf-token"] = decodeURIComponent(csrf);
    const res = await this.app.inject({
      method: method as "GET",
      url: `/api/v1${url}`,
      payload: body as object,
      headers: h,
    });
    for (const c of res.cookies as { name: string; value: string }[]) this.cookies.set(c.name, c.value);
    if (res.statusCode >= 400)
      throw new Error(`${method} ${url} → ${res.statusCode}: ${res.body.slice(0, 500)}`);
    return res.statusCode === 204 ? null : (res.json() as { data: any; meta: any });
  }
  get = async (url: string) => (await this.req("GET", url))!.data;
  post = async (url: string, body: unknown = {}) => (await this.req("POST", url, body))!.data;
  patch = async (url: string, body: unknown) => (await this.req("PATCH", url, body))!.data;
}

async function latency(name: string, c: Client, url: string, method = "GET", body?: unknown) {
  const times: number[] = [];
  await c.req(method, url, body); // warm-up
  for (let i = 0; i < SAMPLES; i++) times.push((await timed(() => c.req(method, url, body)))[1]);
  times.sort((a, b) => a - b);
  const q = (p: number) => times[Math.min(times.length - 1, Math.floor(p * times.length))]!;
  record(`${name} (p50 / p95 / max)`, `${q(0.5).toFixed(0)} / ${q(0.95).toFixed(0)} / ${q(1).toFixed(0)} ms`);
}

// ---------------------------------------------------------------- run

async function main() {
  record("Contacts", N.toLocaleString("en"));
  await resetDatabase(OWNER_URL);
  await migrateUp({ ownerUrl: OWNER_URL, appPassword: APP_PASSWORD, log: () => {} });
  const owner = new pg.Pool({ connectionString: OWNER_URL, max: 2 });
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: appUrl,
    AWS_REGION: "ap-south-1",
    CELL_ID: "load",
    SESSION_SECRET: "load-test-session-secret-that-is-long-enough-123456",
    MFA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
    STORAGE_LOCAL_DIR: mkdtempSync(join(tmpdir(), "vm-load-")),
    LOG_LEVEL: "silent",
    RATE_LIMIT_PER_MINUTE: "1000000",
    AUTH_RATE_LIMIT_PER_MINUTE: "1000000",
    MAX_UPLOAD_BYTES: String(512 * 1024 * 1024),
  });
  const { db } = createDb(config.DATABASE_URL, 10);
  const { app, services } = await buildApp({ config, db, clock: systemClock });
  await app.ready();
  const c = new Client(app);

  // Owner, organization, and a plan without a contact limit.
  const email = "owner@load.test";
  await c.post("/auth/signup", {
    name: "Load Owner",
    email,
    password: "correct horse battery staple 42",
    accept_terms: true,
  });
  const { rows } = await owner.query<{ text: string }>(
    `SELECT j.payload->>'text' AS text FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier = 'system_email:send' AND j.payload->>'to' = $1 ORDER BY j.id DESC LIMIT 1`,
    [email],
  );
  await c.post("/auth/email/verify", { token: /token=([A-Za-z0-9_-]+)/.exec(rows[0]!.text)![1] });
  const org = await c.post("/organizations", {
    display_name: "Load Co",
    country: "IN",
    default_locale: "en-IN",
    time_zone: "Asia/Kolkata",
    currency: "INR",
    accept_dpa: true,
  });
  await owner.query(
    `UPDATE entitlements SET limits = limits || '{"marketable_contacts": null}'::jsonb WHERE organization_id = $1`,
    [org.id],
  );
  await c.post("/custom-fields", {
    key: "plan",
    label: "Plan",
    data_type: "single_select",
    options: PLANS.filter((p, i) => PLANS.indexOf(p) === i).map((p) => ({ value: p, label: p })),
    segmentable: true,
  });
  await c.post("/custom-fields", { key: "orders", label: "Orders", data_type: "number", segmentable: true });
  await c.post("/custom-fields", {
    key: "signup_date",
    label: "Signed up",
    data_type: "date",
    segmentable: true,
  });
  const list = await c.post("/lists", { name: "Imported", brand_id: null });

  // Import: upload, create, map, start, run (the worker's handler, in-process).
  const body = csv(N);
  record("CSV size", `${(Buffer.byteLength(body) / 1024 / 1024).toFixed(0)} MB`);
  const [fileId, uploadMs] = await timed(async () => {
    const f = await c.post("/files", {
      filename: "load.csv",
      mime_type: "text/csv",
      size_bytes: Buffer.byteLength(body),
      purpose: "import",
      brand_id: null,
    });
    await c.req("PUT", `/files/${f.file.id}/content`, body, { "content-type": "text/csv" });
    await c.post(`/files/${f.file.id}/complete`);
    return f.file.id as string;
  });
  record("Upload", secs(uploadMs));
  const [imp, analyseMs] = await timed(() => c.post("/imports", { file_id: fileId }));
  record("Import: read header and count rows", secs(analyseMs));
  await c.patch(`/imports/${imp.id}`, {
    mapping: {
      ...imp.mapping,
      "4": "attributes.plan",
      "5": "attributes.orders",
      "6": "attributes.signup_date",
      "7": "tags",
    },
    options: { list_id: list.id, consent: { channel: "email", status: "opted_in", basis: "consent" } },
  });
  await c.post(`/imports/${imp.id}/start`, {
    attestation: { wording: "Yes, email me news.", collected_via: "Load test fixture" },
  });
  const [, importMs] = await timed(() => services.imports.run(org.id, imp.id));
  const done = await c.get(`/imports/${imp.id}`);
  if (done.status !== "completed") throw new Error(`Import ended ${done.status}: ${JSON.stringify(done)}`);
  record(
    "Import: run",
    `${secs(importMs)} (${Math.round(N / (importMs / 1000)).toLocaleString("en")} rows/s)`,
  );
  record(
    "Import: result",
    `${done.created_count.toLocaleString("en")} created, ${done.failed_count} failed, ${done.skipped_count} skipped`,
  );
  const sizes = await owner.query<{ name: string; size: string }>(
    `SELECT relname AS name, pg_size_pretty(pg_total_relation_size(c.oid)) AS size FROM pg_class c
      WHERE relname IN ('contacts', 'contact_identifiers', 'consent_records', 'contact_subscriptions', 'contact_tags', 'list_memberships', 'outbox_events')
      ORDER BY pg_total_relation_size(c.oid) DESC`,
  );
  record("Table sizes", sizes.rows.map((r) => `${r.name} ${r.size}`).join(", "));
  await owner.query("ANALYZE");

  // Segments: estimate (API, live count) and refresh (worker handler), first and repeat.
  const tags: { id: string; name: string }[] = await c.get("/tags");
  const vip = tags.find((t) => t.name === "vip")!.id;
  const newsletter = tags.find((t) => t.name === "newsletter")!.id;
  const g = (match: "all" | "any", conditions: unknown[]) => ({ type: "group", match, conditions });
  const SEGMENTS: [string, unknown][] = [
    [
      "Marketable in India",
      g("all", [
        { type: "field", field: "country", operator: "in", value: ["IN"] },
        { type: "consent", channel: "email", operator: "is", state: "marketable" },
      ]),
    ],
    [
      "VIP or frequent buyers",
      g("any", [
        { type: "tag", operator: "has_any", tag_ids: [vip] },
        { type: "field", field: "attributes.orders", operator: "gte", value: 30 },
      ]),
    ],
    [
      "Recent paid sign-ups, not newsletter",
      g("all", [
        { type: "field", field: "attributes.plan", operator: "in", value: ["pro", "enterprise"] },
        { type: "field", field: "attributes.signup_date", operator: "within_last_days", value: 90 },
        { type: "tag", operator: "has_none", tag_ids: [newsletter] },
        g("any", [
          { type: "field", field: "country", operator: "in", value: ["DE", "FR", "ES", "IT", "NL"] },
          { type: "field", field: "last_name", operator: "starts_with", value: "K" },
        ]),
      ]),
    ],
    ["Everyone in the list", g("all", [{ type: "list", operator: "in_any", list_ids: [list.id] }])],
  ];
  let firstSegment = "";
  for (const [name, rules] of SEGMENTS) {
    const [, estMs] = await timed(() => c.post("/segments/estimate", { rules, brand_id: null }));
    const seg = await c.post("/segments", { name, brand_id: null, rules });
    firstSegment ||= seg.id;
    const [, refreshMs] = await timed(() => services.segments.refresh(org.id, seg.id, "manual"));
    const [, againMs] = await timed(() => services.segments.refresh(org.id, seg.id, "manual"));
    const after = await c.get(`/segments/${seg.id}`);
    if (after.refresh_status !== "ready")
      throw new Error(`Segment ${name}: ${after.refresh_status} ${after.refresh_error}`);
    record(
      `Segment "${name}"`,
      `${after.member_count.toLocaleString("en")} members; estimate ${secs(estMs)}, first refresh ${secs(refreshMs)}, repeat refresh ${secs(againMs)}`,
    );
  }

  // API reads behind the audience screens.
  const someone = (await c.get(`/contacts?q=${encodeURIComponent(`user${Math.floor(N / 2)}@load.test`)}`))[0];
  await latency("Contacts list, first page", c, "/contacts?limit=50");
  await latency(
    "Contacts search by email",
    c,
    `/contacts?q=${encodeURIComponent(`user${Math.floor(N / 3)}@load.test`)}`,
  );
  await latency("Contacts search by name", c, "/contacts?q=Pillai&limit=50");
  await latency("Contacts filtered by tag", c, `/contacts?tag_id=${vip}&limit=50`);
  await latency("Contacts filtered by segment", c, `/contacts?segment_id=${firstSegment}&limit=50`);
  await latency("Contact detail", c, `/contacts/${someone.id}`);
  await latency("Contact timeline", c, `/contacts/${someone.id}/timeline`);
  await latency("Segment members, first page", c, `/segments/${firstSegment}/members?limit=50`);

  const out = process.env.LOAD_RESULTS ?? join(tmpdir(), "veyra-load-results.json");
  writeFileSync(out, JSON.stringify({ contacts: N, at: new Date().toISOString(), results }, null, 2));
  console.log(`\nResults written to ${out}`);
  await app.close();
  await db.destroy();
  await owner.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
