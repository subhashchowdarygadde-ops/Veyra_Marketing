import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addMember,
  createTestEnv,
  data,
  expectStatus,
  ownerWithOrg,
  uploadCsv,
  type TestEnv,
} from "./helpers.js";

/** CSV imports, merges and exports (audience module, Phase 2 slice 2b). */
let env: TestEnv;
let o: Awaited<ReturnType<typeof ownerWithOrg>>;

beforeAll(async () => {
  env = await createTestEnv();
  o = await ownerWithOrg(env, "Import Co");
});
afterAll(() => env.close());

async function runImport(id: string) {
  await env.services.imports.run(o.orgId, id);
  return data(await o.client.get(`/imports/${id}`));
}

async function contactByEmail(email: string) {
  const list = data<any[]>(await o.client.get(`/contacts?q=${encodeURIComponent(email)}`));
  const hit = list.find((c) => c.email === email);
  return hit ? data(await o.client.get(`/contacts/${hit.id}`)) : null;
}

async function events(type: string) {
  const { rows } = await env.owner.query(
    "SELECT payload FROM outbox_events WHERE organization_id = $1 AND event_type = $2 ORDER BY occurred_at",
    [o.orgId, type],
  );
  return rows.map((r) => r.payload);
}

describe("imports", () => {
  it("reads the header, suggests a mapping and imports with tags, a list and attested consent", async () => {
    expectStatus(
      await o.client.post("/custom-fields", {
        key: "plan",
        label: "Plan",
        data_type: "single_select",
        options: [{ value: "pro", label: "Pro" }],
      }),
      201,
    );
    const list = data(await o.client.post("/lists", { name: "Imported leads", brand_id: o.defaultBrandId }));
    const csv = [
      "Email Address;First Name;Last name;Company;Country;Plan;Tags",
      "anita@import.test;Anita;Rao;Rao Ltd;in;pro;vip, events",
      "ben@import.test;Ben;;;DE;;",
      "not-an-email;Bad;Row;;;;",
      "carla@import.test;Carla;Diaz;;XX;;",
      ";No;Identifier;;;;",
      '"=HYPERLINK(""x"")@import.test";Formula;Row;;;;',
    ].join("\n");
    const fileId = await uploadCsv(o.client, csv);
    const created = await o.client.post("/imports", { file_id: fileId });
    expectStatus(created, 201);
    const imp = data(created);
    expect(imp).toMatchObject({ status: "uploaded", delimiter: ";", total_rows: 6 });
    expect(imp.columns).toEqual([
      "Email Address",
      "First Name",
      "Last name",
      "Company",
      "Country",
      "Plan",
      "Tags",
    ]);
    expect(imp.mapping).toEqual({
      "0": "email",
      "1": "first_name",
      "2": "last_name",
      "3": "company_name",
      "4": "country",
      "5": "attributes.plan",
      "6": "tags",
    });
    expect(imp.preview).toHaveLength(5);

    expectStatus(
      await o.client.patch(`/imports/${imp.id}`, {
        options: {
          tag_names: ["Spring import"],
          list_id: list.id,
          consent: { channel: "email", status: "opted_in", basis: "consent" },
        },
      }),
      200,
    );
    // Opting contacts in needs an attestation of how they agreed.
    const missing = await o.client.post(`/imports/${imp.id}/start`, {});
    expectStatus(missing, 422);
    expect(missing.json().error.details[0].field).toBe("attestation");
    const started = await o.client.post(`/imports/${imp.id}/start`, {
      attestation: {
        wording: "Yes, send me product news by email.",
        collected_via: "Webinar sign-up form 2026",
      },
    });
    expectStatus(started, 200);
    expect(data(started).status).toBe("queued");
    const { rows: jobs } = await env.owner.query(
      `SELECT j.payload FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE t.identifier = 'audience_import:run' AND j.payload->>'import_id' = $1`,
      [imp.id],
    );
    expect(jobs).toHaveLength(1);

    const done = await runImport(imp.id);
    expect(done).toMatchObject({
      status: "completed",
      processed_rows: 6,
      created_count: 2,
      updated_count: 0,
      failed_count: 4,
      error_report_available: true,
    });

    const anita = await contactByEmail("anita@import.test");
    expect(anita).toMatchObject({
      first_name: "Anita",
      company_name: "Rao Ltd",
      country: "IN",
      source: "import",
      source_ref: imp.id,
    });
    expect(anita.attributes).toEqual({ plan: "pro" });
    expect(anita.tags.map((t: any) => t.name).sort()).toEqual(["Spring import", "events", "vip"]);
    expect(anita.lists.map((l: any) => l.id)).toEqual([list.id]);
    expect(anita.marketing.email).toMatchObject({ status: "opted_in", basis: "consent", marketable: true });
    const history = data(await o.client.get(`/contacts/${anita.id}/consent`));
    const rec = history.records.find((r: any) => r.topic_id === null);
    expect(rec).toMatchObject({ source: "import", source_ref: imp.id });
    expect(rec.evidence).toMatchObject({
      wording: "Yes, send me product news by email.",
      collected_via: "Webinar sign-up form 2026",
    });

    const errors = data<any[]>(await o.client.get(`/imports/${imp.id}/errors`));
    expect(errors.map((e) => e.row_number)).toEqual([3, 4, 5, 6]);
    expect(errors[1].errors[0].field).toBe("country");

    // The error report has the original rows; cells that look like formulas are neutralised.
    const report = await o.client.get(`/imports/${imp.id}/error-report`);
    expectStatus(report, 200);
    expect(report.headers["content-type"]).toContain("text/csv");
    const lines = report.body.trim().split("\r\n");
    expect(lines[0]).toBe("row,errors,Email Address,First Name,Last name,Company,Country,Plan,Tags");
    expect(lines).toHaveLength(5);
    expect(lines[1]).toMatch(/^3,/);
    expect(lines[4]).toContain(`"'=HYPERLINK(""x"")@import.test"`);
    expect(await events("import.finished")).toContainEqual({
      import_id: imp.id,
      status: "completed",
      created: 2,
      updated: 0,
      skipped: 0,
      failed: 4,
    });

    // Running the job again (a retry) does nothing.
    expect((await runImport(imp.id)).created_count).toBe(2);
  });

  it("creates new contacts in bulk with the same records as one by one, and handles repeats and existing contacts", async () => {
    // An organization of its own: its default topic must not change the other tests.
    const b = await ownerWithOrg(env, "Bulk Co");
    const find = async (email: string) => {
      const hit = data<any[]>(await b.client.get(`/contacts?q=${encodeURIComponent(email)}`)).find(
        (c) => c.email === email,
      );
      return data(await b.client.get(`/contacts/${hit.id}`));
    };
    const ofOrg = async (type: string) =>
      (
        await env.owner.query(
          "SELECT payload FROM outbox_events WHERE organization_id = $1 AND event_type = $2",
          [b.orgId, type],
        )
      ).rows.map((r) => r.payload);
    const existing = data(await b.client.post("/contacts", { email: "kept@bulk.test", first_name: "Kept" }));
    const topic = data(
      await b.client.post("/subscription-topics", {
        brand_id: b.defaultBrandId,
        name: "Bulk default",
        default_for_new: true,
      }),
    );
    const list = data(await b.client.post("/lists", { name: "Bulk list", brand_id: null }));
    const rows = Array.from({ length: 30 }, (_, i) => `new${i}@bulk.test,New${i},"${i % 2 ? "a, b" : ""}"`);
    const csv = [
      "email,first_name,tags",
      ...rows,
      "new3@bulk.test,Repeated,",
      "kept@bulk.test,Changed,c",
      "bad-email,Bad,",
    ].join("\n");
    const imp = data(await b.client.post("/imports", { file_id: await uploadCsv(b.client, csv) }));
    expectStatus(
      await b.client.patch(`/imports/${imp.id}`, {
        options: { list_id: list.id, consent: { channel: "email", status: "opted_in", basis: "consent" } },
      }),
      200,
    );
    expectStatus(
      await b.client.post(`/imports/${imp.id}/start`, {
        attestation: { wording: "Yes, email me news.", collected_via: "Bulk import test" },
      }),
      200,
    );
    await env.services.imports.run(b.orgId, imp.id);
    const done = data(await b.client.get(`/imports/${imp.id}`));
    expect(done).toMatchObject({ created_count: 30, updated_count: 2, failed_count: 1 });

    const n1 = await find("new1@bulk.test");
    expect(n1).toMatchObject({ first_name: "New1", source: "import", source_ref: imp.id });
    expect(n1.tags.map((t: any) => t.name).sort()).toEqual(["a", "b"]);
    expect(n1.lists.map((l: any) => l.id)).toEqual([list.id]);
    expect(n1.marketing.email).toMatchObject({ status: "opted_in", marketable: true });
    const consent = data(await b.client.get(`/contacts/${n1.id}/consent`));
    expect(consent.topics.find((t: any) => t.topic_id === topic.id)?.status).toBe("opted_in");
    expect(consent.records.find((r: any) => r.topic_id === null)).toMatchObject({
      source: "import",
      actor_type: "system",
      evidence: expect.objectContaining({ import_id: imp.id, wording: "Yes, email me news." }),
    });
    // The repeated row updated the contact the batch had just created; the existing contact was updated.
    expect((await find("new3@bulk.test")).first_name).toBe("Repeated");
    expect((await find("kept@bulk.test")).first_name).toBe("Changed");
    expect((await find("kept@bulk.test")).id).toBe(existing.id);

    const created = (await ofOrg("contact.created")).filter((e) => e.source === "import");
    const ours = created.filter((e) => e.contact_id === n1.id);
    expect(ours).toEqual([
      expect.objectContaining({
        contact_id: n1.id,
        source: "import",
        email_present: true,
        lifecycle_stage: "subscriber",
      }),
    ]);
    const added = (await ofOrg("list.member_added")).filter((e) => e.list_id === list.id);
    expect(added).toHaveLength(31);
    const { rows: audits } = await env.owner.query(
      "SELECT count(*)::int AS n FROM audit_logs WHERE organization_id = $1 AND action = 'contact.created' AND actor_type = 'system'",
      [b.orgId],
    );
    expect(audits[0].n).toBe(30);
  });

  it("refuses a formula-like row value from reaching a spreadsheet through the report", async () => {
    const fileId = await uploadCsv(o.client, "email,first_name\n=1+1,Eve\n");
    const imp = data(await o.client.post("/imports", { file_id: fileId }));
    expectStatus(await o.client.post(`/imports/${imp.id}/start`, {}), 200);
    await runImport(imp.id);
    const report = await o.client.get(`/imports/${imp.id}/error-report`);
    expect(report.body.split("\r\n")[1]).toContain(",'=1+1,");
  });

  it("updates existing contacts, never overrides an opt-out with an imported opt-in, and honours modes", async () => {
    const c = data(await o.client.post("/contacts", { email: "optout@import.test", first_name: "Old" }));
    expectStatus(
      await o.client.post(`/contacts/${c.id}/consent`, { channel: "email", status: "opted_out" }),
      200,
    );
    const fileId = await uploadCsv(
      o.client,
      "email,first_name\noptout@import.test,New\nfresh@import.test,Fresh\n",
    );
    const imp = data(await o.client.post("/imports", { file_id: fileId }));
    await o.client.patch(`/imports/${imp.id}`, {
      options: { consent: { channel: "email", status: "opted_in", basis: "consent" } },
    });
    await o.client.post(`/imports/${imp.id}/start`, {
      attestation: { wording: "I agree to receive emails.", collected_via: "Trade fair list" },
    });
    const done = await runImport(imp.id);
    expect(done).toMatchObject({ created_count: 1, updated_count: 1, consent_kept_count: 1 });
    const after = data(await o.client.get(`/contacts/${c.id}`));
    expect(after.first_name).toBe("New");
    expect(after.marketing.email.status).toBe("opted_out");

    const file2 = await uploadCsv(
      o.client,
      "email,first_name\noptout@import.test,Skipped\nbrandnew@import.test,X\n",
    );
    const createOnly = data(await o.client.post("/imports", { file_id: file2 }));
    await o.client.patch(`/imports/${createOnly.id}`, { options: { mode: "create_only" } });
    await o.client.post(`/imports/${createOnly.id}/start`, {});
    expect(await runImport(createOnly.id)).toMatchObject({ created_count: 1, skipped_count: 1 });
    expect(data(await o.client.get(`/contacts/${c.id}`)).first_name).toBe("New");

    const file3 = await uploadCsv(
      o.client,
      "email,first_name\noptout@import.test,Updated\nnobody@import.test,X\n",
    );
    const updateOnly = data(await o.client.post("/imports", { file_id: file3 }));
    await o.client.patch(`/imports/${updateOnly.id}`, { options: { mode: "update_only" } });
    await o.client.post(`/imports/${updateOnly.id}/start`, {});
    expect(await runImport(updateOnly.id)).toMatchObject({ updated_count: 1, skipped_count: 1 });
    expect(await contactByEmail("nobody@import.test")).toBeNull();
  });

  it("validates the mapping and refuses a file without data or identifier column", async () => {
    const empty = await uploadCsv(o.client, "email,first_name\n");
    expectStatus(await o.client.post("/imports", { file_id: empty }), 422);
    const fileId = await uploadCsv(o.client, "Name,City\nA,B\n");
    const imp = data(await o.client.post("/imports", { file_id: fileId }));
    expect(imp.mapping).toEqual({ "1": "city" });
    const start = await o.client.post(`/imports/${imp.id}/start`, {});
    expectStatus(start, 422);
    expect(start.json().error.details[0].field).toBe("mapping");
    expectStatus(await o.client.patch(`/imports/${imp.id}`, { mapping: { "0": "nonsense" } }), 422);
    expectStatus(await o.client.patch(`/imports/${imp.id}`, { mapping: { "9": "email" } }), 422);
    expectStatus(await o.client.patch(`/imports/${imp.id}`, { mapping: { "0": "attributes.missing" } }), 422);
    expectStatus(await o.client.post(`/imports/${imp.id}/cancel`), 200);
    expectStatus(await o.client.post(`/imports/${imp.id}/start`, {}), 409);
  });

  it("keeps import files private to the uploader and needs the import permission", async () => {
    const fileId = await uploadCsv(o.client, "email\nprivate@import.test\n");
    const manager = await addMember(env, o.client, "marketing_manager");
    expectStatus(await manager.client.post("/imports", { file_id: fileId }), 404);
    expectStatus(await manager.client.get(`/files/${fileId}`), 404);
    const imp = data(await o.client.post("/imports", { file_id: fileId }));
    await o.client.post(`/imports/${imp.id}/start`, {});
    await runImport(imp.id);
    // Others see the import and its counts, but not the rows (error report) of someone else's file.
    expect(data(await manager.client.get(`/imports/${imp.id}`)).error_report_available).toBe(false);
    expectStatus(await manager.client.get(`/imports/${imp.id}/error-report`), 404);

    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.get("/imports"), 403);
    expectStatus(
      await viewer.client.post("/files", {
        filename: "x.csv",
        mime_type: "text/csv",
        size_bytes: 3,
        purpose: "import",
        brand_id: null,
      }),
      403,
    );
    // Opting contacts in on import is a compliance statement.
    const campaign = await addMember(env, o.client, "campaign_manager");
    const f2 = await uploadCsv(campaign.client, "email\ncm@import.test\n");
    const imp2 = data(await campaign.client.post("/imports", { file_id: f2 }));
    await campaign.client.patch(`/imports/${imp2.id}`, {
      options: { consent: { channel: "email", status: "opted_in", basis: "consent" } },
    });
    expectStatus(
      await campaign.client.post(`/imports/${imp2.id}/start`, {
        attestation: { wording: "Agreed to marketing emails.", collected_via: "Shop checkout" },
      }),
      403,
    );
  });

  it("stops at a cancel between batches and resumes after an interruption", async () => {
    const rows = Array.from({ length: 1200 }, (_, i) => `bulk${i}@import.test`);
    const fileId = await uploadCsv(o.client, `email\n${rows.join("\n")}\n`);
    const imp = data(await o.client.post("/imports", { file_id: fileId }));
    await o.client.post(`/imports/${imp.id}/start`, {});
    // Simulates a worker that stopped after the first batch.
    await env.owner.query("UPDATE imports SET status = 'running', processed_rows = 500 WHERE id = $1", [
      imp.id,
    ]);
    const done = await runImport(imp.id);
    expect(done).toMatchObject({
      status: "completed",
      processed_rows: 1200,
      created_count: 700,
      total_rows: 1200,
    });
    expect(await contactByEmail("bulk0@import.test")).toBeNull();
    expect(await contactByEmail("bulk1199@import.test")).not.toBeNull();

    const f2 = await uploadCsv(o.client, `email\n${rows.map((r) => `x${r}`).join("\n")}\n`);
    const imp2 = data(await o.client.post("/imports", { file_id: f2 }));
    await o.client.post(`/imports/${imp2.id}/start`, {});
    expectStatus(await o.client.post(`/imports/${imp2.id}/cancel`), 200);
    expect((await runImport(imp2.id)).created_count).toBe(0);
  });
});

describe("merge", () => {
  it("merges duplicates into a survivor, moving identifiers, tags, lists and the most restrictive consent", async () => {
    const tag = data(await o.client.post("/tags", { name: "Merge tag" }));
    const list = data(await o.client.post("/lists", { name: "Merge list", brand_id: o.defaultBrandId }));
    const a = data(await o.client.post("/contacts", { email: "survivor@merge.test", first_name: "Sam" }));
    const b = data(
      await o.client.post("/contacts", {
        email: "dupe@merge.test",
        phone: "+4915112345678",
        last_name: "Smith",
        company_name: "Dupe GmbH",
        first_name: "Samuel",
      }),
    );
    await o.client.post(`/contacts/${b.id}/tags`, { add: [tag.id] });
    await o.client.post(`/contacts/${b.id}/lists`, { add: [list.id] });
    await o.client.post(`/contacts/${a.id}/consent`, {
      channel: "email",
      status: "opted_in",
      basis: "consent",
    });
    await o.client.post(`/contacts/${b.id}/consent`, { channel: "email", status: "opted_out" });
    await o.client.post(`/contacts/${b.id}/consent`, {
      channel: "sms",
      status: "opted_in",
      basis: "consent",
    });

    const merged = await o.client.post(`/contacts/${a.id}/merge`, { contact_ids: [b.id] });
    expectStatus(merged, 200);
    const mergeId = data(merged).merge_id;
    expectStatus(await o.client.get(`/contacts/${b.id}`), 404);
    const s = data(await o.client.get(`/contacts/${a.id}`));
    expect(s).toMatchObject({
      email: "survivor@merge.test",
      phone: "+4915112345678",
      first_name: "Sam",
      last_name: "Smith",
      company_name: "Dupe GmbH",
    });
    expect(s.tags.map((t: any) => t.id)).toContain(tag.id);
    expect(s.lists.map((l: any) => l.id)).toContain(list.id);
    expect(s.marketing.email.status).toBe("opted_out");
    expect(s.marketing.sms.status).toBe("opted_in");
    // The merged address still finds the survivor (dedupe on import and API).
    const up = await o.client.post("/contacts/upsert", { email: "dupe@merge.test", city: "Berlin" });
    expectStatus(up, 200);
    expect(data(up).id).toBe(a.id);
    expect((await events("contact.merged")).at(-1)).toEqual({ contact_id: a.id, merged_ids: [b.id] });

    // Changed since the merge: undo is refused.
    const history = data<any[]>(await o.client.get(`/contacts/${a.id}/merges`));
    expect(history[0]).toMatchObject({ id: mergeId, merged_ids: [b.id] });
    expectStatus(await o.client.post(`/merges/${mergeId}/undo`), 409);
  });

  it("undoes a merge, restoring the merged contact with its id, data and consent", async () => {
    const a = data(await o.client.post("/contacts", { email: "keep@merge.test" }));
    const b = data(await o.client.post("/contacts", { email: "back@merge.test", first_name: "Bea" }));
    await o.client.post(`/contacts/${a.id}/consent`, {
      channel: "email",
      status: "opted_in",
      basis: "consent",
    });
    await o.client.post(`/contacts/${b.id}/consent`, { channel: "email", status: "opted_out" });
    const mergeId = data(await o.client.post(`/contacts/${a.id}/merge`, { contact_ids: [b.id] })).merge_id;
    expect(data(await o.client.get(`/contacts/${a.id}`)).first_name).toBe("Bea");

    const undone = await o.client.post(`/merges/${mergeId}/undo`);
    expectStatus(undone, 200);
    expect(data(undone).restored_ids).toEqual([b.id]);
    const a2 = data(await o.client.get(`/contacts/${a.id}`));
    const b2 = data(await o.client.get(`/contacts/${b.id}`));
    expect(a2.first_name).toBeNull();
    expect(a2.marketing.email.status).toBe("opted_in");
    expect(b2).toMatchObject({ email: "back@merge.test", first_name: "Bea" });
    expect(b2.marketing.email.status).toBe("opted_out");
    expect(data(await o.client.get(`/contacts/${b.id}/consent`)).records).toHaveLength(1);
    const up = await o.client.post("/contacts/upsert", { email: "back@merge.test" });
    expect(data(up).id).toBe(b.id);
    expectStatus(await o.client.post(`/merges/${mergeId}/undo`), 409);

    // Undo is possible for 30 days.
    const c = data(await o.client.post("/contacts", { email: "late@merge.test" }));
    const late = data(await o.client.post(`/contacts/${a.id}/merge`, { contact_ids: [c.id] })).merge_id;
    await env.owner.query(
      "UPDATE contact_merges SET undo_until = now() - interval '1 minute' WHERE id = $1",
      [late],
    );
    expectStatus(await o.client.post(`/merges/${late}/undo`), 409);
    expect(await env.services.merges.clearExpiredSnapshots()).toBeGreaterThan(0);
    const { rows } = await env.owner.query("SELECT snapshot FROM contact_merges WHERE id = $1", [late]);
    expect(rows[0].snapshot).toBeNull();
  });

  it("needs the merge permission and refuses invalid selections", async () => {
    const a = data(await o.client.post("/contacts", { email: "p1@merge.test" }));
    const b = data(await o.client.post("/contacts", { email: "p2@merge.test" }));
    expectStatus(await o.client.post(`/contacts/${a.id}/merge`, { contact_ids: [a.id] }), 422);
    expectStatus(
      await o.client.post(`/contacts/${a.id}/merge`, {
        contact_ids: ["00000000-0000-4000-8000-000000000000"],
      }),
      404,
    );
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.post(`/contacts/${a.id}/merge`, { contact_ids: [b.id] }), 403);
  });
});

describe("exports", () => {
  it("exports filtered contacts as CSV for the requester only, then expires the file", async () => {
    const tag = data(await o.client.post("/tags", { name: "Export me" }));
    const c = data(
      await o.client.post("/contacts", {
        email: "export1@export.test",
        first_name: "=cmd|' /C calc'!A0",
        last_name: "Doe",
      }),
    );
    await o.client.post(`/contacts/${c.id}/tags`, { add: [tag.id] });
    const res = await o.client.post("/exports", {
      filters: { tag_id: tag.id },
      fields: ["email", "first_name", "last_name", "tags", "email_marketing"],
    });
    expectStatus(res, 202);
    const exp = data(res);
    expect(exp).toMatchObject({ kind: "contacts", status: "queued", filters: { tag_id: tag.id } });
    expectStatus(await o.client.get(`/exports/${exp.id}/download`), 409);
    await env.services.exports.run(o.orgId, exp.id);
    const ready = data(await o.client.get(`/exports/${exp.id}`));
    expect(ready).toMatchObject({ status: "completed", row_count: 1, download_available: true });
    const file = await o.client.get(`/exports/${exp.id}/download`);
    expectStatus(file, 200);
    expect(file.headers["content-disposition"]).toContain(`contacts-${exp.id}.csv`);
    expect(file.body).toBe(
      `email,first_name,last_name,tags,email_marketing\r\nexport1@export.test,'=cmd|' /C calc'!A0,Doe,Export me,not_set\r\n`,
    );

    const manager = await addMember(env, o.client, "marketing_manager");
    expectStatus(await manager.client.get(`/exports/${exp.id}`), 404);
    expectStatus(await manager.client.get(`/exports/${exp.id}/download`), 404);
    expect(data<any[]>(await manager.client.get("/exports"))).toEqual([]);
    const viewer = await addMember(env, o.client, "viewer");
    expectStatus(await viewer.client.post("/exports", { filters: {} }), 403);
    expectStatus(await o.client.post("/exports", { filters: {}, fields: ["password"] }), 422);

    await env.owner.query("UPDATE exports SET expires_at = now() - interval '1 minute' WHERE id = $1", [
      exp.id,
    ]);
    expect(await env.services.exports.expire()).toBeGreaterThan(0);
    expect(data(await o.client.get(`/exports/${exp.id}`)).status).toBe("expired");
    expectStatus(await o.client.get(`/exports/${exp.id}/download`), 409);
  });

  it("builds a data subject access export as JSON (compliance only)", async () => {
    const c = data(await o.client.post("/contacts", { email: "dsr@export.test", first_name: "Dana" }));
    await o.client.post(`/contacts/${c.id}/consent`, {
      channel: "email",
      status: "opted_in",
      basis: "consent",
    });
    const res = await o.client.post(`/contacts/${c.id}/data-export`);
    expectStatus(res, 202);
    const exp = data(res);
    await env.services.exports.run(o.orgId, exp.id);
    const file = await o.client.get(`/exports/${exp.id}/download`);
    expectStatus(file, 200);
    const body = file.json();
    expect(body.profile).toMatchObject({ id: c.id, primary_email: "dsr@export.test", first_name: "Dana" });
    expect(body.identifiers).toEqual([expect.objectContaining({ type: "email", value: "dsr@export.test" })]);
    expect(body.consent_records).toHaveLength(1);
    expect(body.subscriptions[0]).toMatchObject({ channel: "email", status: "opted_in" });
    const campaign = await addMember(env, o.client, "campaign_manager");
    expectStatus(await campaign.client.post(`/contacts/${c.id}/data-export`), 403);
  });
});
