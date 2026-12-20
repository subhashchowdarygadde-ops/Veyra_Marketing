import { describe, expect, it } from "vitest";
import {
  DEFAULT_DEFINITION,
  DEFAULT_SETTINGS,
  needsDoubleOptIn,
  originOf,
  parseSubmission,
  validateForm,
  type FormDefinition,
} from "../../src/modules/forms/domain/definition.js";

const TOPIC = "0190f0d0-0000-7000-8000-000000000001";
const form: FormDefinition = {
  submit_label: "Join",
  fields: [
    { id: "email", type: "email", label: "Email", required: true, maps_to: "email" },
    {
      id: "size",
      type: "select",
      label: "Size",
      maps_to: "attributes.company_size",
      options: [{ value: "s", label: "Small" }],
    },
    {
      id: "interests",
      type: "checkboxes",
      label: "Interests",
      maps_to: "attributes.interests",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    },
    { id: "country", type: "text", label: "Country", maps_to: "country" },
    {
      id: "src",
      type: "hidden",
      label: "Source",
      maps_to: "attributes.signup_source",
      default_value: "footer",
    },
    {
      id: "news",
      type: "consent",
      label: "News",
      consent: { channel: "email", topic_id: TOPIC, text: "Yes, email me." },
    },
  ],
};
const custom = new Map([
  ["company_size", "single_select"],
  ["interests", "multi_select"],
  ["signup_source", "text"],
]);
const fields = (errors: { field?: string }[]) => errors.map((e) => e.field);

describe("validateForm", () => {
  it("accepts the default and a full form, and collects topic ids", () => {
    expect(validateForm(DEFAULT_DEFINITION, DEFAULT_SETTINGS, new Map()).errors).toEqual([]);
    const r = validateForm(form, DEFAULT_SETTINGS, custom);
    expect(r.errors).toEqual([]);
    expect([...r.topicIds]).toEqual([TOPIC]);
  });

  it("needs an identifier, and the right one for each consent channel", () => {
    const r = validateForm(
      {
        submit_label: "Go",
        fields: [
          { id: "name", type: "text", label: "Name", maps_to: "first_name" },
          { id: "sms", type: "consent", label: "SMS", consent: { channel: "sms", text: "Text me" } },
        ],
      },
      DEFAULT_SETTINGS,
      new Map(),
    );
    expect(fields(r.errors)).toEqual(["definition.fields", "definition.fields.1.consent.channel"]);
  });

  it("refuses duplicate keys and targets, unknown fields and mismatched types", () => {
    const r = validateForm(
      {
        submit_label: "Go",
        fields: [
          { id: "email", type: "email", label: "Email", maps_to: "email" },
          { id: "email", type: "text", label: "Again", maps_to: "first_name" },
          { id: "b", type: "text", label: "B", maps_to: "first_name" },
          {
            id: "c",
            type: "checkboxes",
            label: "C",
            maps_to: "attributes.company_size",
            options: [{ value: "x", label: "X" }],
          },
          { id: "d", type: "text", label: "D", maps_to: "lifecycle_stage" },
          { id: "e", type: "phone", label: "E", maps_to: "first_name" },
          { id: "f", type: "hidden", label: "F" },
        ],
      },
      DEFAULT_SETTINGS,
      custom,
    );
    expect(fields(r.errors)).toEqual(
      expect.arrayContaining([
        "definition.fields.1.id",
        "definition.fields.2.maps_to",
        "definition.fields.3.maps_to",
        "definition.fields.4.maps_to",
        "definition.fields.5.maps_to",
        "definition.fields.6.maps_to",
      ]),
    );
  });

  it("checks settings: redirect, double opt-in countries and origins", () => {
    const r = validateForm(
      DEFAULT_DEFINITION,
      {
        ...DEFAULT_SETTINGS,
        success_message: "",
        redirect_url: "http://example.com/thanks",
        double_opt_in: "countries",
        double_opt_in_countries: [],
        allowed_origins: ["https://example.com/", "https://ok.example.com"],
      },
      new Map(),
    );
    expect(fields(r.errors)).toEqual([
      "settings.redirect_url",
      "settings.double_opt_in_countries",
      "settings.allowed_origins.0",
    ]);
  });
});

describe("parseSubmission", () => {
  it("maps answers to the contact, custom fields and ticked consents", () => {
    const p = parseSubmission(form, {
      email: " ana@example.com ",
      size: "s",
      interests: ["a", "b"],
      country: "de",
      src: "tampered",
      news: "on",
      unknown: "ignored",
    });
    expect(p.errors).toEqual([]);
    expect(p.contact).toEqual({
      email: "ana@example.com",
      country: "DE",
      attributes: { company_size: "s", interests: ["a", "b"], signup_source: "footer" },
    });
    expect(p.consents).toEqual([
      { channel: "email", topic_id: TOPIC, text: "Yes, email me.", field_id: "news" },
    ]);
    expect(p.data).not.toHaveProperty("unknown");
  });

  it("reports missing and invalid answers; unticked consent records nothing", () => {
    const p = parseSubmission(form, { size: "xl", interests: ["a", "z"], news: false });
    expect(fields(p.errors)).toEqual(["email", "size", "interests"]);
    expect(p.consents).toEqual([]);
    expect(parseSubmission(form, { email: "a@b.c", country: "x".repeat(3000) }).errors[0]?.field).toBe(
      "country",
    );
  });
});

describe("double opt-in and origins", () => {
  it("applies double opt-in by setting and country", () => {
    expect(needsDoubleOptIn(DEFAULT_SETTINGS, "DE")).toBe(false);
    expect(needsDoubleOptIn({ ...DEFAULT_SETTINGS, double_opt_in: "on" }, null)).toBe(true);
    const de = {
      ...DEFAULT_SETTINGS,
      double_opt_in: "countries" as const,
      double_opt_in_countries: ["DE", "AT"],
    };
    expect(needsDoubleOptIn(de, "DE")).toBe(true);
    expect(needsDoubleOptIn(de, "IN")).toBe(false);
    // Unknown country: confirm, to be safe.
    expect(needsDoubleOptIn(de, null)).toBe(true);
  });

  it("normalises origins and allows plain http only on localhost", () => {
    expect(originOf("https://www.example.com/page?x=1")).toBe("https://www.example.com");
    expect(originOf("http://localhost:3000/x")).toBe("http://localhost:3000");
    expect(originOf("http://example.com")).toBeNull();
    expect(originOf("javascript:alert(1)")).toBeNull();
    expect(originOf("null")).toBeNull();
  });
});

describe("multi-step and conditional forms", () => {
  const steps: FormDefinition = {
    submit_label: "Send",
    step_titles: ["You", "Your company"],
    fields: [
      { id: "email", type: "email", label: "Email", required: true, maps_to: "email" },
      {
        id: "kind",
        type: "radio",
        label: "You are",
        required: true,
        options: [
          { value: "person", label: "A person" },
          { value: "business", label: "A business" },
        ],
      },
      {
        id: "company",
        type: "text",
        label: "Company",
        required: true,
        maps_to: "company_name",
        step: 1,
        show_if: { field: "kind", values: ["business"] },
      },
      { id: "note", type: "textarea", label: "Anything else", step: 1 },
    ],
  };
  const check = (d: FormDefinition) =>
    validateForm(d, DEFAULT_SETTINGS, new Map()).errors.map((e) => e.field);

  it("accepts steps in order with titles and conditions on earlier choice fields", () => {
    expect(check(steps)).toEqual([]);
  });

  it("refuses gaps, steps out of order, wrong titles and bad conditions", () => {
    const f = steps.fields;
    expect(check({ ...steps, fields: [f[0]!, f[1]!, { ...f[3]!, step: 2 }] })).toContain(
      "definition.fields.2.step",
    );
    expect(
      check({ ...steps, fields: [f[0]!, { ...f[1]!, step: 1 }, f[3]!, { ...f[3]!, id: "n2", step: 0 }] }),
    ).toContain("definition.fields.3.step");
    expect(check({ ...steps, step_titles: ["Only one"] })).toContain("definition.step_titles");
    expect(
      check({
        ...steps,
        fields: [f[0]!, f[1]!, { ...f[2]!, show_if: { field: "note", values: ["x"] } }, f[3]!],
      }),
    ).toContain("definition.fields.2.show_if.field");
    expect(
      check({
        ...steps,
        fields: [f[0]!, f[1]!, { ...f[2]!, show_if: { field: "kind", values: ["robot"] } }, f[3]!],
      }),
    ).toContain("definition.fields.2.show_if.values");
    expect(
      check({
        ...steps,
        fields: [{ ...f[0]!, show_if: { field: "kind", values: ["person"] } }, f[1]!, f[2]!, f[3]!],
      }),
    ).toEqual(expect.arrayContaining(["definition.fields.0.show_if.field", "definition.fields.0.show_if"]));
  });

  it("ignores fields whose condition is not met, and checks them when it is", () => {
    const person = parseSubmission(steps, { email: "a@b.test", kind: "person", company: "Ignored" });
    expect(person.errors).toEqual([]);
    expect(person.data).not.toHaveProperty("company");
    expect(person.contact).not.toHaveProperty("company_name");

    const business = parseSubmission(steps, { email: "a@b.test", kind: "business" });
    expect(business.errors.map((e) => e.field)).toEqual(["company"]);
    const ok = parseSubmission(steps, { email: "a@b.test", kind: "business", company: "Acme" });
    expect(ok.contact.company_name).toBe("Acme");
  });
});
