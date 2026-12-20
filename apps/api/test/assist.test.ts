import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WritingModel, WritingResult } from "../src/modules/content/index.js";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/** Writing assist (Phase 6, AI-01) with a stand-in model: no AI provider is called in tests. */
class FakeModel implements WritingModel {
  readonly name = "fake";
  prompts: string[] = [];
  next: WritingResult = { status: "ok", suggestions: [] };
  async suggest(prompt: string) {
    this.prompts.push(prompt);
    return this.next;
  }
}

const model = new FakeModel();
let env: TestEnv;
let off: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;

beforeAll(async () => {
  env = await createTestEnv({}, { writingModel: model });
  off = await createTestEnv();
  o = await ownerWithOrg(env, "Assist Co");
});
afterAll(async () => {
  await env.close();
  await off.close();
});

describe("writing assist", () => {
  it("is off unless a provider is configured", async () => {
    const x = await ownerWithOrg(off, "No AI Co");
    expect(data(await x.client.get("/assist/status"))).toMatchObject({ available: false });
    expectStatus(
      await x.client.post("/assist/suggestions", {
        task: "rewrite",
        text: "Hello",
        brand_id: x.defaultBrandId,
      }),
      503,
    );
  });

  it("sends only the task, tone, brand and text, and filters what comes back", async () => {
    expect(data(await o.client.get("/assist/status")).available).toBe(true);
    model.next = {
      status: "ok",
      suggestions: [
        "Hi {{ contact.first_name }}, our sale starts now. Reply STOP to opt out",
        '"Sale on now, {{contact.first_name}}! Reply STOP to opt out"',
        "Hi {{ contact.email }}, sale now. Reply STOP to opt out",
        "{% if x %}sneaky{% endif %}",
        "",
        "hi {{ contact.first_name }}, our sale starts now. reply stop to opt out",
        "x".repeat(200),
      ],
    };
    const res = data(
      await o.client.post("/assist/suggestions", {
        task: "sms",
        tone: "friendly",
        text: "Hi {{ contact.first_name }}, our big summer sale starts today. Reply STOP to opt out",
        brand_id: o.defaultBrandId,
      }),
    );
    expect(res.suggestions).toEqual([
      "Hi {{ contact.first_name }}, our sale starts now. Reply STOP to opt out",
      "Sale on now, {{contact.first_name}}! Reply STOP to opt out",
    ]);
    const prompt = model.prompts.at(-1)!;
    expect(prompt).toContain("Tone: friendly");
    expect(prompt).toContain("<text>\nHi {{ contact.first_name }}, our big summer sale");
    expect(prompt).toMatch(/Brand: /);

    const audit = data<any[]>(await o.client.get("/audit-logs?limit=20"));
    const entry = audit.find((a) => a.action === "assist.used");
    expect(entry.changes).toMatchObject({ task: "sms", provider: "fake", result: "ok" });
    expect(JSON.stringify(entry)).not.toContain("summer sale");
  });

  it("explains a declined request and a failure, and follows permissions", async () => {
    model.next = { status: "declined" };
    const declined = data(
      await o.client.post("/assist/suggestions", {
        task: "rewrite",
        text: "Hello",
        brand_id: o.defaultBrandId,
      }),
    );
    expect(declined).toMatchObject({ suggestions: [], message: expect.stringContaining("No suggestions") });
    model.next = { status: "failed" };
    expectStatus(
      await o.client.post("/assist/suggestions", {
        task: "rewrite",
        text: "Hello",
        brand_id: o.defaultBrandId,
      }),
      503,
    );
    expectStatus(
      await o.client.post("/assist/suggestions", {
        task: "rewrite",
        text: "x".repeat(5001),
        brand_id: o.defaultBrandId,
      }),
      422,
    );
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(
      await viewer.client.post("/assist/suggestions", {
        task: "rewrite",
        text: "Hi",
        brand_id: o.defaultBrandId,
      }),
      403,
    );
  });
});
