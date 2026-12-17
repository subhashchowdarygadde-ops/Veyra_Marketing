import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, createTestEnv, data, expectStatus, ownerWithOrg, type TestEnv } from "./helpers.js";

/** Segments (segmentation module, Phase 2 slice 2c): rules, estimates, refreshes and membership. */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;
const c: Record<string, string> = {};
let vip: string;
let news: string;

const group = (conditions: unknown[], match: "all" | "any" = "all") => ({ type: "group", match, conditions });

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Segment Co");
  expectStatus(
    await o.client.post("/custom-fields", { key: "score", label: "Score", data_type: "number" }),
    201,
  );
  expectStatus(
    await o.client.post("/custom-fields", {
      key: "interests",
      label: "Interests",
      data_type: "multi_select",
      options: [
        { value: "golf", label: "Golf" },
        { value: "tennis", label: "Tennis" },
      ],
    }),
    201,
  );
  vip = data(await o.client.post("/tags", { name: "vip" })).id;
  news = data(await o.client.post("/lists", { name: "Newsletter", brand_id: null })).id;
  const people = [
    {
      key: "anna",
      email: "anna@seg.test",
      first_name: "Anna",
      country: "DE",
      lifecycle_stage: "customer",
      attributes: { score: 90, interests: ["golf"] },
    },
    {
      key: "ben",
      email: "ben@seg.test",
      first_name: "Ben",
      country: "IN",
      lifecycle_stage: "lead",
      attributes: { score: 40, interests: ["tennis"] },
    },
    {
      key: "cara",
      email: "cara@seg.test",
      first_name: "Cara",
      country: "DE",
      lifecycle_stage: "lead",
      attributes: { score: 70 },
    },
    { key: "dev", phone: "+491701234567", first_name: "Dev", country: "FR", lifecycle_stage: "subscriber" },
  ];
  for (const { key, ...p } of people) c[key] = data(await o.client.post("/contacts", p)).id;
  await o.client.post(`/contacts/${c.anna}/tags`, { add: [vip] });
  await o.client.post(`/contacts/${c.cara}/tags`, { add: [vip] });
  await o.client.post(`/contacts/${c.ben}/lists`, { add: [news] });
  for (const k of ["anna", "ben"])
    expectStatus(
      await o.client.post(`/contacts/${c[k]}/consent`, {
        channel: "email",
        status: "opted_in",
        basis: "consent",
      }),
      200,
    );
  expectStatus(
    await o.client.post(`/contacts/${c.cara}/consent`, { channel: "email", status: "opted_out" }),
    200,
  );
});
afterAll(() => env.close());

async function estimate(rules: unknown) {
  const res = await o.client.post("/segments/estimate", { rules });
  expectStatus(res, 200);
  const d = data(res);
  return { count: d.count as number, ids: (d.sample as { id: string }[]).map((x) => x.id).sort() };
}
const ids = (...keys: string[]) => keys.map((k) => c[k]!).sort();

async function events(type: string, segmentId: string) {
  const { rows } = await env.owner.query(
    "SELECT payload->>'contact_id' AS id FROM outbox_events WHERE organization_id = $1 AND event_type = $2 AND payload->>'segment_id' = $3",
    [o.orgId, type, segmentId],
  );
  return rows.map((r) => r.id as string).sort();
}

describe("rules", () => {
  it("evaluates fields, custom fields, tags, lists and consent", async () => {
    expect(
      await estimate(group([{ type: "field", field: "country", operator: "in", value: ["de"] }])),
    ).toEqual({
      count: 2,
      ids: ids("anna", "cara"),
    });
    expect(
      (await estimate(group([{ type: "field", field: "country", operator: "not_in", value: ["DE"] }]))).ids,
    ).toEqual(ids("ben", "dev"));
    expect(
      (await estimate(group([{ type: "field", field: "email", operator: "ends_with", value: "@SEG.test" }])))
        .ids,
    ).toEqual(ids("anna", "ben", "cara"));
    expect((await estimate(group([{ type: "field", field: "email", operator: "is_not_set" }]))).ids).toEqual(
      ids("dev"),
    );
    expect(
      (await estimate(group([{ type: "field", field: "attributes.score", operator: "gte", value: 70 }]))).ids,
    ).toEqual(ids("anna", "cara"));
    expect(
      (
        await estimate(
          group([{ type: "field", field: "attributes.score", operator: "between", value: [80, 30] }]),
        )
      ).ids,
    ).toEqual(ids("ben", "cara"));
    expect(
      (
        await estimate(
          group([
            { type: "field", field: "attributes.interests", operator: "includes_any", value: ["golf"] },
          ]),
        )
      ).ids,
    ).toEqual(ids("anna"));
    expect(
      (
        await estimate(
          group([
            { type: "field", field: "attributes.interests", operator: "excludes_all", value: ["golf"] },
          ]),
        )
      ).ids,
    ).toEqual(ids("ben", "cara", "dev"));
    expect((await estimate(group([{ type: "tag", operator: "has_none", tag_ids: [vip] }]))).ids).toEqual(
      ids("ben", "dev"),
    );
    expect((await estimate(group([{ type: "list", operator: "in_any", list_ids: [news] }]))).ids).toEqual(
      ids("ben"),
    );
    expect(
      (await estimate(group([{ type: "consent", channel: "email", operator: "is", state: "marketable" }])))
        .ids,
    ).toEqual(ids("anna", "ben"));
    expect(
      (await estimate(group([{ type: "consent", channel: "email", operator: "is", state: "not_set" }]))).ids,
    ).toEqual(ids("dev"));
    // Nested groups: (vip AND customer) OR on the newsletter list.
    expect(
      (
        await estimate(
          group(
            [
              group([
                { type: "tag", operator: "has_any", tag_ids: [vip] },
                { type: "field", field: "lifecycle_stage", operator: "in", value: ["customer"] },
              ]),
              { type: "list", operator: "in_any", list_ids: [news] },
            ],
            "any",
          ),
        )
      ).ids,
    ).toEqual(ids("anna", "ben"));
  });

  it("treats a suppressed address as not marketable", async () => {
    const rules = group([{ type: "consent", channel: "email", operator: "is", state: "suppressed" }]);
    expect((await estimate(rules)).count).toBe(0);
    const s = data(await o.client.post("/suppressions", { channel: "email", identifier: "BEN@seg.test" }));
    expect((await estimate(rules)).ids).toEqual(ids("ben"));
    expect(
      (await estimate(group([{ type: "consent", channel: "email", operator: "is", state: "marketable" }])))
        .ids,
    ).toEqual(ids("anna"));
    expectStatus(await o.client.delete(`/suppressions/${s.id}`), 204);
  });

  it("binds values, so text that looks like SQL or a pattern is matched literally", async () => {
    for (const value of ["' OR 1=1 --", "%", "_", "\\"])
      expect(
        (await estimate(group([{ type: "field", field: "first_name", operator: "contains", value }]))).count,
      ).toBe(0);
  });

  it("reports invalid rules by path", async () => {
    const res = await o.client.post("/segments/estimate", {
      rules: group([
        { type: "field", field: "nope", operator: "equals", value: "x" },
        { type: "field", field: "country", operator: "gt", value: 1 },
        { type: "field", field: "attributes.score", operator: "equals", value: "high" },
        { type: "consent", channel: "fax", operator: "is", state: "marketable" },
      ]),
    });
    expectStatus(res, 422);
    const fields = res.json().error.details.map((d: { field: string }) => d.field);
    expect(fields).toEqual([
      "rules.conditions.0.field",
      "rules.conditions.1.operator",
      "rules.conditions.2.value",
      "rules.conditions.3.channel",
    ]);
    const deep = group([group([group([group([{ type: "tag", operator: "has_any", tag_ids: [vip] }])])])]);
    expectStatus(await o.client.post("/segments/estimate", { rules: deep }), 422);
    // Ids that do not exist in the organization.
    const missing = group([
      { type: "tag", operator: "has_any", tag_ids: ["00000000-0000-7000-8000-000000000000"] },
    ]);
    expectStatus(await o.client.post("/segments/estimate", { rules: missing }), 422);
  });
});

describe("saved segments", () => {
  let id: string;

  it("is created, refreshed by the worker and lists its members with entered events", async () => {
    const created = await o.client.post("/segments", {
      name: "German contacts",
      brand_id: null,
      rules: group([{ type: "field", field: "country", operator: "in", value: ["DE"] }]),
    });
    expectStatus(created, 201);
    const s = data(created);
    id = s.id;
    expect(s).toMatchObject({ version: 1, refresh_status: "pending", member_count: 0, time_based: false });
    const { rows: jobs } = await env.owner.query(
      `SELECT j.payload FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'segments:refresh' AND j.payload->>'segment_id' = $1`,
      [id],
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toMatchObject({ organization_id: o.orgId, trigger: "saved" });

    await env.services.segments.refresh(o.orgId, id, "saved");
    const after = data(await o.client.get(`/segments/${id}`));
    expect(after).toMatchObject({ refresh_status: "ready", member_count: 2 });
    expect(after.refreshes[0]).toMatchObject({
      trigger: "saved",
      status: "completed",
      entered: 2,
      exited: 0,
      member_count: 2,
    });
    const members = data<any[]>(await o.client.get(`/segments/${id}/members`));
    expect(members.map((m) => m.id).sort()).toEqual(ids("anna", "cara"));
    expect(members[0]).toHaveProperty("email");
    expect(await events("segment.entered", id)).toEqual(ids("anna", "cara"));

    // The contacts list and exports filter by segment.
    const listed = data<any[]>(await o.client.get(`/contacts?segment_id=${id}`))
      .map((x) => x.id)
      .sort();
    expect(listed).toEqual(ids("anna", "cara"));
  });

  it("makes a new version when the rules change, and contacts that no longer match exit", async () => {
    const res = await o.client.patch(`/segments/${id}`, {
      version: 1,
      rules: group([
        { type: "field", field: "country", operator: "in", value: ["DE"] },
        { type: "tag", operator: "has_any", tag_ids: [vip] },
        { type: "field", field: "lifecycle_stage", operator: "in", value: ["customer"] },
      ]),
    });
    expectStatus(res, 200);
    expect(data(res)).toMatchObject({ version: 2, refresh_status: "pending" });
    // A stale version is refused.
    expectStatus(await o.client.patch(`/segments/${id}`, { version: 1, name: "Old" }), 409);
    // Renaming keeps the version.
    expect(data(await o.client.patch(`/segments/${id}`, { name: "German VIP customers" })).version).toBe(2);

    await env.services.segments.refresh(o.orgId, id, "saved");
    const s = data(await o.client.get(`/segments/${id}`));
    expect(s).toMatchObject({ member_count: 1, name: "German VIP customers" });
    expect(s.refreshes[0]).toMatchObject({ version: 2, entered: 0, exited: 1 });
    expect(await events("segment.exited", id)).toEqual(ids("cara"));

    // Refreshing again with no change records nothing new.
    await env.services.segments.refresh(o.orgId, id, "manual");
    expect(data(await o.client.get(`/segments/${id}`)).refreshes[0]).toMatchObject({
      entered: 0,
      exited: 0,
      trigger: "manual",
    });
    const { rows } = await env.owner.query(
      "SELECT version FROM segment_versions WHERE segment_id = $1 ORDER BY version",
      [id],
    );
    expect(rows.map((r) => r.version)).toEqual([1, 2]);
  });

  it("keeps names unique and archives and restores", async () => {
    const dup = await o.client.post("/segments", {
      name: "german vip customers",
      brand_id: null,
      rules: group([{ type: "tag", operator: "has_any", tag_ids: [vip] }]),
    });
    expectStatus(dup, 409);
    expect(data(await o.client.post(`/segments/${id}/archive`)).archived_at).not.toBeNull();
    expect(data<any[]>(await o.client.get("/segments")).map((x) => x.id)).not.toContain(id);
    expect(data<any[]>(await o.client.get("/segments?include_archived=true")).map((x) => x.id)).toContain(id);
    expectStatus(await o.client.post(`/segments/${id}/refresh`), 409);
    expectStatus(await o.client.patch(`/segments/${id}`, { name: "x" }), 409);
    expect(data(await o.client.post(`/segments/${id}/restore`)).archived_at).toBeNull();
    expectStatus(await o.client.post(`/segments/${id}/refresh`), 202);
  });

  it("refreshes rules that depend on time on the hourly schedule, in the organization's time zone", async () => {
    const created = data(
      await o.client.post("/segments", {
        name: "New this week",
        brand_id: null,
        rules: group([{ type: "field", field: "created_at", operator: "within_last_days", value: 7 }]),
      }),
    );
    expect(created.time_based).toBe(true);
    await env.services.segments.refresh(o.orgId, created.id, "saved");
    expect(data(await o.client.get(`/segments/${created.id}`)).member_count).toBe(4);

    await env.owner.query(
      "UPDATE segments SET last_refreshed_at = now() - interval '2 hours' WHERE id = $1",
      [created.id],
    );
    await env.owner.query("DELETE FROM graphile_worker._private_jobs WHERE key = $1", [
      `segment:${created.id}`,
    ]);
    expect(await env.services.segments.scheduleDue()).toBeGreaterThanOrEqual(1);
    const { rows } = await env.owner.query(
      "SELECT payload FROM graphile_worker._private_jobs WHERE key = $1",
      [`segment:${created.id}`],
    );
    expect(rows[0].payload).toMatchObject({ trigger: "scheduled" });

    // Ten days later nobody was created in the last week.
    env.clock.advance(10 * 24 * 60 * 60_000);
    try {
      await env.services.segments.refresh(o.orgId, created.id, "scheduled");
    } finally {
      env.clock.advance(-10 * 24 * 60 * 60_000);
    }
    const { rows: seg } = await env.owner.query("SELECT member_count FROM segments WHERE id = $1", [
      created.id,
    ]);
    expect(seg[0].member_count).toBe(0);
  });

  it("needs segments.write to change and segments.read to view", async () => {
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get("/segments"), 200);
    expectStatus(await viewer.client.get(`/segments/${id}`), 200);
    expectStatus(
      await viewer.client.post("/segments", {
        name: "x",
        brand_id: null,
        rules: group([{ type: "tag", operator: "has_any", tag_ids: [vip] }]),
      }),
      403,
    );
    expectStatus(await viewer.client.post(`/segments/${id}/refresh`), 403);
    const manager = await addMember(env, o.client, "campaign_manager");
    expectStatus(
      await manager.client.post("/segments", {
        name: "Manager segment",
        brand_id: null,
        rules: group([{ type: "tag", operator: "has_any", tag_ids: [vip] }]),
      }),
      201,
    );
  });

  it("refuses a contacts filter on a segment that does not exist", async () => {
    expectStatus(await o.client.get("/contacts?segment_id=00000000-0000-7000-8000-000000000000"), 404);
    expectStatus(
      await o.client.post("/exports", { filters: { segment_id: "00000000-0000-7000-8000-000000000000" } }),
      404,
    );
  });
});
