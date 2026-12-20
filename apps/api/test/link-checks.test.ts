import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { starterDocument } from "@veyra-marketing/content-model";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classify, contentLinks, createLinkChecker } from "../src/modules/campaigns/index.js";
import { createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/**
 * Link reachability (Phase 3 slice 3d part 5, CMP-04): the links of a campaign are checked against a
 * real local HTTP server (redirects, missing pages, bot protection), stored for 24 hours, and broken
 * ones show as readiness warnings. Private addresses are never requested outside tests.
 */

let env: TestEnv;
let server: Server;
let base: string;
let hits = 0;

beforeAll(async () => {
  env = await createTestEnv({ WEBHOOKS_ALLOW_PRIVATE: "true", DNS_TEST_DOMAINS: "true" });
  server = createServer((req, res) => {
    hits++;
    const routes: Record<string, [number, Record<string, string>?]> = {
      "/ok": [200],
      "/moved": [301, { location: "/ok" }],
      "/loop": [302, { location: "/loop" }],
      "/missing": [404],
      "/forbidden": [403],
      "/down": [503],
    };
    const [status, headers] = routes[req.url ?? ""] ?? [404];
    res.writeHead(status, headers);
    res.end("<html>page</html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server?.close(r));
  await env?.close();
});

describe("link rules", () => {
  it("lists web links once, without our own hosts", () => {
    const html =
      '<a href="https://shop.example.com/a?x=1&amp;y=2">A</a> <a href="https://shop.example.com/a?x=1&amp;y=2">A</a> ' +
      '<a href="mailto:a@b.c">M</a> <a href="https://app.veyra.test/unsubscribe">U</a> <a href="http://b.example.org/">B</a>';
    expect(contentLinks(html, new Set(["app.veyra.test"]))).toEqual([
      "https://shop.example.com/a?x=1&y=2",
      "http://b.example.org/",
    ]);
  });

  it("calls missing pages, server errors and unknown hosts broken, and bot blocks unverified", () => {
    const c = (status: number | null, notFound = false, refused = false) =>
      classify({ status, notFound, refused });
    expect(c(200)).toBe("ok");
    expect(c(404)).toBe("broken");
    expect(c(410)).toBe("broken");
    expect(c(503)).toBe("broken");
    expect(c(403)).toBe("unverified");
    expect(c(429)).toBe("unverified");
    expect(c(null)).toBe("unverified");
    expect(c(null, true)).toBe("broken");
    expect(c(null, false, true)).toBe("broken");
  });

  it("follows redirects and never requests private addresses unless allowed", async () => {
    const check = createLinkChecker({ allowPrivate: true });
    expect(await check(`${base}/moved`)).toMatchObject({
      result: "ok",
      status: 200,
      final_url: `${base}/ok`,
    });
    expect(await check(`${base}/missing`)).toMatchObject({ result: "broken", status: 404 });
    expect(await check(`${base}/forbidden`)).toMatchObject({ result: "unverified", status: 403 });
    expect(await check(`${base}/loop`)).toMatchObject({ result: "unverified", error: "Too many redirects" });

    const before = hits;
    const strict = createLinkChecker({ allowPrivate: false });
    expect(await strict(`${base}/ok`)).toMatchObject({
      result: "broken",
      error: "Points to a private address",
    });
    expect(await strict("http://169.254.169.254/latest/meta-data/")).toMatchObject({ result: "broken" });
    expect(hits).toBe(before);
    expect(await strict("https://no-such-host.invalid/")).toMatchObject({
      result: "broken",
      error: "The site was not found",
    });
  });
});

describe("campaign link checks", () => {
  it("checks a campaign's links, reuses the results, and warns about broken ones before launch", async () => {
    const o = await ownerWithOrg(env, "Links Co");
    const doc = starterDocument();
    for (const s of doc.sections)
      for (const col of s.columns) col.blocks = col.blocks.filter((b) => b.type !== "logo");
    const column = doc.sections
      .flatMap((s) => s.columns)
      .find((c) => c.blocks.some((b) => b.type === "button"))!;
    const button = column.blocks.find((b) => b.type === "button")!;
    column.blocks = column.blocks.filter((b) => b.type !== "button");
    for (const path of ["/ok", "/moved", "/missing", "/forbidden", "/down"])
      column.blocks.push({ ...button, id: `btn-${path.slice(1)}`, url: `${base}${path}` } as typeof button);
    const c = data(await o.client.post("/campaigns", { name: "Links", brand_id: o.defaultBrandId }));
    const patched = await o.client.patch(`/campaigns/${c.id}`, { document: doc, subject: "Our links" });
    expectStatus(patched, 200);

    const before = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    expect(before.warnings.map((w: any) => w.code)).not.toContain("broken_links");

    const checked = data<any[]>(await o.client.post(`/campaigns/${c.id}/check-links`, {}));
    expect(checked).toHaveLength(5);
    const by = Object.fromEntries(checked.map((l) => [new URL(l.url).pathname, l]));
    expect(by["/ok"]).toMatchObject({ result: "ok", message: "Works" });
    expect(by["/moved"]).toMatchObject({ result: "ok", message: `Works (goes on to ${base}/ok)` });
    expect(by["/missing"]).toMatchObject({ result: "broken", message: "The page does not exist (404)" });
    expect(by["/forbidden"]).toMatchObject({ result: "unverified" });
    expect(by["/down"]).toMatchObject({ result: "broken", status: 503 });

    // Checked again within 24 hours: the stored results are used, nothing is requested.
    const hitsBefore = hits;
    expect(data<any[]>(await o.client.post(`/campaigns/${c.id}/check-links`, {}))).toHaveLength(
      checked.length,
    );
    expect(hits).toBe(hitsBefore);
    await o.client.post(`/campaigns/${c.id}/check-links`, { fresh: true });
    expect(hits).toBeGreaterThan(hitsBefore);

    const after = data(await o.client.get(`/campaigns/${c.id}/readiness`));
    const warning = after.warnings.find((w: any) => w.code === "broken_links");
    expect(warning.message).toContain("2 links could not be reached");
    expect(warning.message).toContain(`${base}/missing`);
    expect(after.blocking.map((b: any) => b.code)).not.toContain("broken_links");

    // Another organization's checks are not visible.
    const other = await ownerWithOrg(env, "Other Links Co");
    expectStatus(await other.client.post(`/campaigns/${c.id}/check-links`, {}), 404);
  });
});
