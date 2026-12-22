import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import pg from "pg";
import { expect } from "vitest";
import { buildApp, type AppDeps } from "../src/app.js";
import { loadConfig } from "../src/config/env.js";
import { TestClock } from "../src/shared/clock.js";
import { createDb, type Db } from "../src/shared/db.js";
import { TEST_OWNER_URL, testAppUrl } from "./env.js";

export const PASSWORD = "correct horse battery staple 42";

export interface TestEnv {
  app: FastifyInstance;
  db: Db;
  clock: TestClock;
  owner: pg.Pool;
  services: Awaited<ReturnType<typeof buildApp>>["services"];
  routes: { method: string; url: string }[];
  config: ReturnType<typeof loadConfig>;
  close(): Promise<void>;
}

export async function createTestEnv(
  overrides: Record<string, string> = {},
  deps: Pick<
    AppDeps,
    | "dns"
    | "emailProvider"
    | "snsVerifier"
    | "linkChecker"
    | "writingModel"
    | "socialPublishers"
    | "errorReporter"
  > = {},
): Promise<TestEnv> {
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: testAppUrl(),
    AWS_REGION: "ap-south-1",
    CELL_ID: "test",
    SESSION_SECRET: "test-session-secret-that-is-long-enough-1234567890",
    MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    STORAGE_LOCAL_DIR: mkdtempSync(join(tmpdir(), "vm-files-")),
    LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? "silent",
    RATE_LIMIT_PER_MINUTE: "100000",
    AUTH_RATE_LIMIT_PER_MINUTE: "100000",
    PUBLIC_RATE_LIMIT_PER_MINUTE: "100000",
    ...overrides,
  });
  const { db } = createDb(config.DATABASE_URL, 5);
  const clock = new TestClock(new Date());
  // Tests never look up real DNS: unless a test brings its own, every name is "not found".
  const noDns = {
    txt: () => Promise.reject(new Error("ENOTFOUND")),
    mx: () => Promise.reject(new Error("ENOTFOUND")),
  };
  const { app, services, routes } = await buildApp({ config, db, clock, dns: noDns, ...deps });
  await app.ready();
  const owner = new pg.Pool({ connectionString: TEST_OWNER_URL, max: 2 });
  return {
    app,
    db,
    clock,
    owner,
    services,
    routes,
    config,
    async close() {
      await app.close();
      await db.destroy();
      await owner.end();
    },
  };
}

let counter = 0;
export const uniqueEmail = (label = "user") =>
  `${label}.${Date.now().toString(36)}.${counter++}@example.test`;

/** A browser-like client: keeps cookies and sends the CSRF header on unsafe requests. */
export class Client {
  cookies = new Map<string, string>();
  bearer: string | null = null;
  constructor(private readonly app: FastifyInstance) {}

  async req(
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<LightMyRequestResponse> {
    const h: Record<string, string> = { ...headers };
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const csrf = this.cookies.get("vm_csrf");
    if (csrf && !["GET", "HEAD"].includes(method) && !("x-csrf-token" in h)) h["x-csrf-token"] = csrf;
    if (this.bearer) h.authorization = `Bearer ${this.bearer}`;
    const res = await this.app.inject({
      method: method as "GET",
      url: `/api/v1${url}`,
      payload: body as object,
      headers: h,
    });
    for (const c of res.cookies as { name: string; value: string; maxAge?: number; expires?: Date }[]) {
      if (c.value === "" || (c.expires && c.expires.getTime() < Date.now())) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
    return res;
  }
  get = (url: string) => this.req("GET", url);
  post = (url: string, body?: unknown) => this.req("POST", url, body ?? {});
  patch = (url: string, body: unknown) => this.req("PATCH", url, body);
  put = (url: string, body: unknown) => this.req("PUT", url, body);
  delete = (url: string) => this.req("DELETE", url);
}

export const data = <T = any>(res: LightMyRequestResponse): T => (res.json() as { data: T }).data;

export function expectStatus(res: LightMyRequestResponse, status: number) {
  if (res.statusCode !== status) expect.fail(`expected ${status}, got ${res.statusCode}: ${res.body}`);
}

/** Latest system email to an address (read from the job queue as the owner). */
export async function lastEmail(env: TestEnv, to: string, template: string): Promise<string> {
  const { rows } = await env.owner.query<{ payload: { text: string } }>(
    `SELECT j.payload FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier = 'system_email:send' AND j.payload->>'to' = $1 AND j.payload->>'template' = $2
      ORDER BY j.id DESC LIMIT 1`,
    [to, template],
  );
  if (!rows[0]) throw new Error(`No ${template} email to ${to}`);
  return rows[0].payload.text;
}

export const tokenFrom = (text: string) => /token=([A-Za-z0-9_-]+)/.exec(text)![1]!;

/** Signs up and confirms the email address. */
export async function signUp(env: TestEnv, opts: { email?: string; name?: string; verify?: boolean } = {}) {
  const email = opts.email ?? uniqueEmail();
  const client = new Client(env.app);
  const res = await client.post("/auth/signup", {
    name: opts.name ?? "Test User",
    email,
    password: PASSWORD,
    accept_terms: true,
  });
  expectStatus(res, 201);
  if (opts.verify !== false) {
    const token = tokenFrom(await lastEmail(env, email, "email_verification"));
    expectStatus(await client.post("/auth/email/verify", { token }), 200);
  }
  return { client, email, userId: data(res).id as string };
}

export const ORG = {
  country: "DE",
  default_locale: "de-DE",
  time_zone: "Europe/Berlin",
  currency: "EUR",
  accept_dpa: true,
};

/** Signs up an owner and creates an organization (with its default brand). */
export async function ownerWithOrg(env: TestEnv, name = "Acme GmbH") {
  const u = await signUp(env);
  const res = await u.client.post("/organizations", { display_name: name, ...ORG });
  expectStatus(res, 201);
  const org = data(res);
  return {
    ...u,
    orgId: org.id as string,
    orgSlug: org.slug as string,
    defaultBrandId: org.default_brand_id as string,
  };
}

/** Invites a new user with a role (by system key) and brand access, and has them accept. */
export async function addMember(
  env: TestEnv,
  owner: Client,
  roleKey: string,
  access: { brand_access: "all" | "selected"; brand_ids?: string[] } = { brand_access: "all" },
) {
  const roles = data<any[]>(await owner.get("/roles"));
  const role = roles.find((r) => r.system_key === roleKey);
  if (!role) throw new Error(`No role ${roleKey}`);
  const member = await signUp(env);
  expectStatus(await owner.post("/invitations", { email: member.email, role_id: role.id, ...access }), 201);
  const token = tokenFrom(await lastEmail(env, member.email, "invitation"));
  const accepted = await member.client.post("/invitations/accept", { token });
  expectStatus(accepted, 200);
  return { ...member, memberId: data(accepted).member_id as string };
}

/** Uploads a CSV through the files API (local storage), as the web app does. */
export async function uploadCsv(client: Client, csv: string, filename = "contacts.csv") {
  const size = Buffer.byteLength(csv);
  const created = await client.post("/files", {
    filename,
    mime_type: "text/csv",
    size_bytes: size,
    purpose: "import",
    brand_id: null,
  });
  expectStatus(created, 201);
  const id = data(created).file.id as string;
  expectStatus(await client.req("PUT", `/files/${id}/content`, csv, { "content-type": "text/csv" }), 204);
  expectStatus(await client.post(`/files/${id}/complete`), 200);
  return id;
}
