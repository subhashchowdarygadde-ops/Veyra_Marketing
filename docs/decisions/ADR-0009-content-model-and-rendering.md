# ADR-0009: Block content model, MJML and Liquid

Status: **Accepted** (17 Dec 2026, product owner: D-06)

**Context.** Email editor, landing pages, saved blocks and brand kits must share structure; non-technical users need drag and drop; developers need HTML; user content must never execute code [§10, §13, §15].

**Options for the editor.** (a) Build on our own block model with dnd-kit. (b) Licence a commercial embeddable editor (Unlayer, Beefree). (c) Open-source GrapesJS.

**Decision.** (a), with MJML as the email output and Liquid for personalization.
- `packages/content-model`: versioned JSON schema of a document (sections → rows → columns → blocks), brand tokens, and block types. Same model for email and landing pages with per-target block availability.
- Email render: document → MJML → HTML (+ auto plain text). Landing page render: document → React server components → static HTML/CSS, cached at CDN.
- Personalization: LiquidJS strict mode, whitelisted variables and filters, autoescape, size/time limits; missing variables use declared fallbacks; templates validated at save time.
- Advanced: an "HTML block" and a full-HTML template type, both sanitised against an allow-list.

**Trade-offs.** (b) would ship faster (weeks) but costs per-seat/per-user licence fees, ties our data model to a vendor's JSON, and limits sharing the model with landing pages. Time-boxed: if the editor build exceeds 4 weeks in Phase 3, switch to a licensed editor (D-06).
