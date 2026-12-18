import { describe, expect, it } from "vitest";
import {
  DEFAULT_BRAND_KIT,
  EmailDocument,
  defaultBlock,
  newSection,
  starterDocument,
  withFreshIds,
  type Block,
  type EmailDocument as Doc,
} from "../src/index.js";
import {
  checkLiquid,
  compileEmail,
  renderEmail,
  sampleContext,
  validateEmail,
  type CompileOptions,
} from "../src/render/index.js";

const LOGO = "0193f3d0-7c1e-7a40-9f6e-2b1d4b0c9a11";
const opts = (over: Partial<CompileOptions> = {}): CompileOptions => ({
  brand: {
    name: "Acme",
    kit: { ...DEFAULT_BRAND_KIT, logo_file_id: LOGO },
    footer_text: "Acme Ltd",
    address: "1 Main Road, Pune, IN",
  },
  assetUrl: (id) => (id === LOGO ? `https://assets.example/${id}` : null),
  extraVariables: ["contact.attributes.plan"],
  ...over,
});
const doc = (...blocks: Block[]): Doc => ({ ...starterDocument(), sections: [newSection(1, blocks)] });
const src = (d: Doc, subject = "Hello {{ contact.first_name }}") => ({ subject, preheader: "", document: d });
const ctx = (first_name: string | null) => ({
  ...sampleContext({ organization: "Org", brand: "Acme" }, { plan: "pro" }),
  contact: {
    ...sampleContext({ organization: "Org", brand: "Acme" }).contact,
    first_name,
    attributes: { plan: "pro" },
  },
});

describe("document schema", () => {
  it("accepts the starter document and refuses unknown keys and bad colours", () => {
    expect(EmailDocument.safeParse(starterDocument()).success).toBe(true);
    const bad = starterDocument();
    (bad.settings as Record<string, unknown>).script = "x";
    expect(EmailDocument.safeParse(bad).success).toBe(false);
    const badColour = starterDocument();
    badColour.settings.text_color = "red; background:url(x)";
    expect(EmailDocument.safeParse(badColour).success).toBe(false);
  });

  it("gives copies fresh ids", () => {
    const s = newSection(2, [defaultBlock("text")]);
    const copy = withFreshIds(s);
    expect(copy.id).not.toBe(s.id);
    expect(copy.columns[0]!.blocks[0]!.id).not.toBe(s.columns[0]!.blocks[0]!.id);
  });
});

describe("personalization", () => {
  it("allows known variables and filters only", () => {
    expect(checkLiquid('Hi {{ contact.first_name | default: "there" }}')).toEqual([]);
    expect(checkLiquid("{{ contact.attributes.plan }}", ["contact.attributes.plan"])).toEqual([]);
    expect(
      checkLiquid("{% for x in contact.attributes.plan %}{{ x }}{% endfor %}", ["contact.attributes.plan"]),
    ).toEqual([]);
    expect(checkLiquid("{{ contact.password_hash }}")[0]!.message).toMatch(/Unknown variable/);
    expect(checkLiquid("{{ contact }}")[0]!.message).toMatch(/Unknown variable/);
    expect(checkLiquid("{{ contact.first_name | evil }}")[0]!.message).toMatch(/filter/);
    expect(checkLiquid('{% include "secrets" %}')[0]!.message).toMatch(/not found/);
    expect(checkLiquid('{% render "x" %}')[0]!.message).toMatch(/not found/);
    expect(checkLiquid("{% if contact.first_name %}open")[0]!.message).toMatch(/Personalization error/);
  });
});

describe("validateEmail", () => {
  it("reports problems by path", () => {
    const d = doc(
      { ...(defaultBlock("button") as Extract<Block, { type: "button" }>), url: "javascript:alert(1)" },
      {
        ...(defaultBlock("text") as Extract<Block, { type: "text" }>),
        html: '<p><a href="javascript:x">x</a></p>',
      },
      {
        ...(defaultBlock("image") as Extract<Block, { type: "image" }>),
        src: "http://insecure.example/a.png",
      },
      { ...(defaultBlock("heading") as Extract<Block, { type: "heading" }>), text: "{{ contact.secret }}" },
    );
    const issues = validateEmail(src(d, ""), opts());
    const paths = issues.map((i) => i.path);
    expect(paths).toContain("subject");
    expect(paths).toContain("document.sections.0.columns.0.blocks.0");
    expect(paths).toContain("document.sections.0.columns.0.blocks.1");
    expect(paths).toContain("document.sections.0.columns.0.blocks.2");
    expect(issues.find((i) => i.path.endsWith("blocks.3"))!.message).toMatch(/contact.secret/);
  });

  it("accepts link variables and needs a logo in the brand kit for a logo block", () => {
    const d = doc({
      ...(defaultBlock("button") as Extract<Block, { type: "button" }>),
      url: "{{ preferences_url }}",
    });
    expect(validateEmail(src(d), opts())).toEqual([]);
    const noLogo = opts({ brand: { ...opts().brand, kit: DEFAULT_BRAND_KIT } });
    expect(validateEmail(src(doc(defaultBlock("logo"))), noLogo)[0]!.message).toMatch(/logo/);
    // The starter's button has no address yet: the editor shows that until it is filled in.
    expect(validateEmail(src(starterDocument()), opts()).map((i) => i.message)).toEqual([
      "Use a full address starting with https://, or mailto: or tel:",
    ]);
  });
});

describe("compile and render", () => {
  it("renders HTML and text with escaped personal values and the footer links", async () => {
    const compiled = await compileEmail(
      src(starterDocument(), 'Hi {{ contact.first_name | default: "there" }}'),
      opts(),
    );
    expect(compiled.html).toContain("{{ unsubscribe_url }}");
    expect(compiled.html).toContain("https://assets.example/");

    const out = await renderEmail(compiled, ctx('<script>alert("x")</script>'));
    expect(out.subject).toBe('Hi <script>alert("x")</script>'); // the subject is plain text
    expect(out.html).not.toContain("<script>alert");
    expect(out.html).toContain("&lt;script&gt;");
    expect(out.html).toContain('href="https://example.com/unsubscribe"');
    expect(out.html).toContain("Acme Ltd");
    expect(out.html).toContain("1 Main Road, Pune, IN");
    expect(out.text).toContain("Unsubscribe [https://example.com/unsubscribe]");
    expect(out.text).not.toContain("VQ9TOK");

    const fallback = await renderEmail(compiled, ctx(null));
    expect(fallback.subject).toBe("Hi there");
    expect(fallback.html).toContain("Hi there,");
  });

  it("removes scripts, event handlers and unsafe links from author HTML", async () => {
    const d = doc(
      {
        id: "h1",
        type: "html",
        html: '<div onclick="x()" style="color:#ff0000;position:fixed">ok</div><script>bad()</script><iframe src="https://x"></iframe><img src="javascript:x" /><a href="javascript:bad()">j</a><style>body{}</style>',
      },
      {
        id: "t1",
        type: "text",
        align: "left",
        html: '<p style="color:red">plain <b>bold</b></p><table><tr><td>t</td></tr></table>',
      },
    );
    const { html } = await compileEmail(src(d), opts());
    expect(html).not.toMatch(/onclick|bad\(\)|<iframe|javascript:|position:fixed/);
    expect(html).toContain("color:#ff0000");
    expect(html).toContain("<b>bold</b>");
    expect(html).not.toMatch(/<td>t<\/td>/); // tables are not allowed in text blocks
  });

  it("keeps Liquid working through sanitising and MJML", async () => {
    const d = doc({
      id: "t",
      type: "text",
      align: "left",
      html: '<p>{% if contact.attributes.plan == "pro" %}Thanks for being Pro{% else %}Upgrade{% endif %} <a href="https://x.example/?e={{ contact.email | url_encode }}">link</a></p>',
    });
    const compiled = await compileEmail(src(d), opts());
    const out = await renderEmail(compiled, ctx("A"));
    expect(out.html).toContain("Thanks for being Pro");
    expect(out.html).toContain("https://x.example/?e=asha.rao%40example.com");
  });
});
