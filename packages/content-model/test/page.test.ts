import { describe, expect, it } from "vitest";
import {
  BrandKit,
  DEFAULT_BRAND_KIT,
  resolveBrandKit,
  PageDocument,
  defaultBlock,
  newSection,
  starterDocument,
  starterPage,
  type Block,
} from "../src/index.js";
import {
  compileEmail,
  renderPage,
  validateEmail,
  validatePage,
  type PageOptions,
} from "../src/render/index.js";

const LOGO = "0193f3d0-7c1e-7a40-9f6e-2b1d4b0c9a11";
const FORM = "0193f3d0-7c1e-7a40-9f6e-2b1d4b0c9a22";
const opts: PageOptions = {
  brand: {
    name: "Acme",
    kit: { ...DEFAULT_BRAND_KIT, logo_file_id: LOGO },
    footer_text: null,
    address: null,
  },
  assetUrl: (id) => (id === LOGO ? `https://assets.example/${id}` : null),
  formKey: (id) => (id === FORM ? "frm_public_key_1" : null),
};
const seo = { title: "Free guide", description: "Get the guide" };
const page = (...blocks: Block[]) =>
  PageDocument.parse({ ...starterPage(), sections: [newSection(1, blocks)] });
const form = (form_id: string | null): Block => ({ ...defaultBlock("form"), form_id }) as Block;

describe("landing pages", () => {
  it("the starter page needs only a form to be publishable", () => {
    const start = starterPage({ ...DEFAULT_BRAND_KIT, logo_file_id: LOGO });
    expect(validatePage(start, seo, opts).map((i) => i.message)).toEqual(["Choose a form"]);
  });

  it("renders a fragment with scoped styles and a placeholder for each form", () => {
    const d = page(
      { ...defaultBlock("heading"), text: "Grow <fast>" } as Block,
      { ...defaultBlock("button"), url: "https://example.com/x?a=1&b=2", label: "Go" } as Block,
      form(FORM),
    );
    expect(validatePage(d, seo, opts)).toEqual([]);
    const r = renderPage(d, opts);
    expect(r.forms).toEqual(["frm_public_key_1"]);
    expect(r.html).toContain(
      '<div class="vp-form" style="text-align:center" data-veyra-form="frm_public_key_1"></div>',
    );
    expect(r.html).toContain("Grow &lt;fast&gt;");
    expect(r.html).toContain('href="https://example.com/x?a=1&amp;b=2"');
    expect(r.html.startsWith("<style>")).toBe(true);
  });

  it("strips anything that runs, even in a preview of a page with issues", () => {
    const d = page(
      {
        ...defaultBlock("html"),
        html: '<p onclick="x()">Hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a>',
      } as Block,
      { ...defaultBlock("button"), url: "javascript:alert(1)" } as Block,
      { ...defaultBlock("text"), html: '<p>ok</p><img src=x onerror="alert(1)">' } as Block,
    );
    const messages = validatePage(d, seo, opts).map((i) => i.message);
    expect(messages).toContain("Links can only be https, http, mailto or tel addresses");
    const html = renderPage(d, opts).html;
    expect(html).not.toMatch(/<script|onclick|onerror|javascript:/i);
  });

  it("reports personalization, email-only blocks, unpublished forms and missing SEO", () => {
    const d = page(
      { ...defaultBlock("heading"), text: "Hi {{ contact.first_name }}" } as Block,
      defaultBlock("footer"),
      form("0193f3d0-7c1e-7a40-9f6e-2b1d4b0c9a99"),
      { ...defaultBlock("image"), src: "https://img.example/a.png", alt: "" } as Block,
    );
    const messages = validatePage(d, { title: "", description: "" }, opts).map((i) => i.message);
    expect(messages).toEqual([
      "Enter a page title for search engines",
      "Personalization isn't available on landing pages: remove {{ … }}",
      "This block is for emails only",
      "Publish the form first (it must belong to this page's brand)",
      "Describe the image for people who can't see it",
    ]);
  });

  it("allows wider pages than emails", () => {
    const d = { ...starterPage(), settings: { ...starterPage().settings, width: 1200 } };
    expect(PageDocument.safeParse(d).success).toBe(true);
    expect(PageDocument.safeParse({ ...d, settings: { ...d.settings, width: 1300 } }).success).toBe(false);
  });
});

describe("forms in emails", () => {
  it("are reported and render nothing", async () => {
    const d = { ...starterDocument(), sections: [newSection(1, [form(FORM)])] };
    const o = { ...opts, extraVariables: [] };
    const src = { subject: "Hi", preheader: "", document: d };
    expect(validateEmail(src, o).map((i) => i.message)).toContain("Forms can be used on landing pages only");
    expect((await compileEmail(src, o)).html).not.toContain("data-veyra-form");
  });
});

describe("social links block", () => {
  const withLinks = {
    ...opts,
    brand: {
      ...opts.brand,
      kit: {
        ...opts.brand.kit,
        social_links: [
          { network: "instagram" as const, url: "https://instagram.com/acme" },
          { network: "linkedin" as const, url: "https://www.linkedin.com/company/acme" },
        ],
      },
    },
  };
  const social = defaultBlock("social");

  it("needs links in the brand kit", () => {
    expect(validatePage(page(social), seo, opts).map((i) => i.message)).toContain(
      "Add social links to the brand kit first",
    );
    expect(
      validateEmail(
        {
          subject: "Hi",
          preheader: "",
          document: { ...starterDocument(), sections: [newSection(1, [social])] },
        },
        { ...opts, extraVariables: [] },
      ).map((i) => i.message),
    ).toContain("Add social links to the brand kit first");
  });

  it("renders the kit's links as text links on pages and in emails", async () => {
    expect(validatePage(page(social), seo, withLinks)).toEqual([]);
    const html = renderPage(page(social), withLinks).html;
    expect(html).toContain('href="https://instagram.com/acme"');
    expect(html).toContain(">LinkedIn</a>");
    const email = await compileEmail(
      {
        subject: "Hi",
        preheader: "",
        document: { ...starterDocument(), sections: [newSection(1, [social])] },
      },
      { ...withLinks, extraVariables: [] },
    );
    expect(email.html).toContain('href="https://instagram.com/acme"');
  });

  it("refuses links that are not https", () => {
    const bad = { ...DEFAULT_BRAND_KIT, social_links: [{ network: "x", url: "javascript:alert(1)" }] };
    expect(BrandKit.safeParse(bad).success).toBe(false);
    expect(resolveBrandKit(bad).social_links).toEqual([]);
  });
});
