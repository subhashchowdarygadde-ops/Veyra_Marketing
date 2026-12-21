import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SocialPublisher } from "../src/modules/social/index.js";
import {
  createErrorReporter,
  scrubEvent,
  scrubText,
  type ErrorReporter,
} from "../src/shared/error-reporting.js";
import { createTestEnv, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Error monitoring (launch readiness, Monitoring E): what may leave the process, and that an
 * unhandled API error reaches the reporter with only the request id, method and route.
 */
describe("error report scrubbing", () => {
  it("masks email addresses, bearer tokens, API keys and long secrets", () => {
    const out = scrubText(
      "send to priya@example.com failed: Bearer abc.def.ghi key vm_live_abcdef123 whsec_zzz " +
        "x".repeat(48),
    );
    expect(out).not.toContain("priya@example.com");
    expect(out).not.toContain("abc.def.ghi");
    expect(out).not.toContain("vm_live_abcdef123");
    expect(out).not.toContain("whsec_zzz");
    expect(out).not.toContain("x".repeat(48));
    expect(out).toContain("[email]");
  });

  it("drops request bodies, headers, cookies, query strings, user details and local variables", () => {
    const event = scrubEvent({
      message: "login failed for ana@example.org",
      request: {
        method: "POST",
        url: "https://api.example.com/api/v1/auth/login?token=secret",
        data: { password: "hunter2" },
        headers: { authorization: "Bearer abc", cookie: "vm_session=1" },
        cookies: { vm_session: "1" },
      },
      user: { id: "u1", email: "ana@example.org", ip_address: "1.2.3.4" },
      exception: {
        values: [
          {
            type: "Error",
            value: "duplicate key for ana@example.org",
            stacktrace: { frames: [{ filename: "a.ts", vars: { password: "hunter2" } }] },
          },
        ],
      },
      breadcrumbs: [{ message: "query for ana@example.org", data: { token: "abc", rows: 1 } }],
      extra: { apiKey: "vm_test_1", nested: { password: "hunter2", note: "fine" } },
      contexts: { payment: { card: "4111111111111111" } },
      server_name: "ip-10-0-0-1",
    });
    const json = JSON.stringify(event);
    for (const leaked of [
      "hunter2",
      "ana@example.org",
      "token=secret",
      "vm_session",
      "1.2.3.4",
      "4111111111111111",
      "ip-10-0-0-1",
    ])
      expect(json).not.toContain(leaked);
    expect(event.request).toEqual({ method: "POST", url: "https://api.example.com/api/v1/auth/login" });
    expect(event.user).toEqual({ id: "u1" });
    expect(event.extra.nested.note).toBe("fine");
    expect(event.breadcrumbs[0]!.data.rows).toBe(1);
  });

  it("sends nothing when no DSN is configured", () => {
    const r = createErrorReporter({ environment: "test", service: "api" });
    expect(r.enabled).toBe(false);
  });
});

describe("API error reporting", () => {
  const captured: { err: unknown; context?: Record<string, unknown> }[] = [];
  const reporter: ErrorReporter = {
    enabled: true,
    capture: (err, context) => captured.push({ err, context }),
    flush: async () => {},
  };
  // An adapter that breaks stands in for any unexpected failure inside a route.
  const broken: SocialPublisher = {
    network: "linkedin",
    provider: "broken",
    connection: async () => {
      throw new Error("adapter crashed for ops@example.com");
    },
    publish: async () => ({ ok: false, code: "x", message: "x" }),
  };
  let env: TestEnv;
  beforeAll(async () => {
    env = await createTestEnv({}, { socialPublishers: [broken], errorReporter: reporter });
  });
  afterAll(() => env.close());

  it("reports unhandled errors with the request id and route, and answers with a generic 500", async () => {
    const { client } = await ownerWithOrg(env);
    const res = await client.get("/social-connections");
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("ops@example.com");
    expect(captured).toHaveLength(1);
    expect(captured[0]!.context).toMatchObject({ method: "GET", route: "/api/v1/social-connections" });
    expect(captured[0]!.context?.requestId).toBeTruthy();
  });

  it("does not report expected client errors", async () => {
    const before = captured.length;
    const { client } = await ownerWithOrg(env);
    await client.get("/social-posts/00000000-0000-0000-0000-000000000000");
    expect(captured.length).toBe(before);
  });
});
