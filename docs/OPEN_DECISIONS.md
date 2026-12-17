# Open Decisions

Only decisions that genuinely need the product owner. **Accepted:** D-01, D-02, D-03 (17 Dec 2026, see the Accepted section). The rest stay open until their phase. Each has a recommendation; if you agree, reply "accept D-xx" (or "accept all") and the ADRs move to Accepted.

| Id | Decision | Options | Recommendation | Why | Blocks |
|---|---|---|---|---|---|
| **D-04** | First commercial launch scope | (a) After Phase 4 (audience, forms, email, journeys); (b) after Phase 3 (no journeys); (c) after Phase 6 | **(a)** | Journeys are the core differentiator; launching without them competes on price with Mailchimp/Brevo | Planning |
| **D-05** | Email provider account | (a) Amazon SES in the VEYRA AWS account (ADR-0010); (b) Postmark/SendGrid | **(a)** — and you apply for SES production access when Phase 3 starts | Lowest cost, same cloud; adapter keeps options open | Phase 3 live sending |
| **D-06** | Email/page editor | (a) Build on own block model (ADR-0009); (b) licence Unlayer/Beefree | **(a)**, time-boxed to 4 weeks with (b) as fallback | No per-seat licence, one model for email + pages + blocks | Phase 3 |
| **D-07** | Error tracking vendor | Sentry SaaS, self-hosted GlitchTip, CloudWatch only | **Sentry SaaS free/team tier** behind an adapter | Low cost, best DX; easy to replace | Phase 1 (free tier, no paid commitment) |
| **D-08** | Packaging principle | Bill by (a) marketable contacts; (b) all contacts; (c) sends only | **(a)**, with sends included per tier and usage add-ons | Honest differentiator vs Mailchimp; aligns cost with value | Phase 1 entitlements model (not pricing itself) |
| **D-09** | VEYRA's own subscription billing for Marketing | (a) Entitlements/metering now, billing later via a payment provider or VEYRA Hub; (b) build billing now | **(a)** | Hub is expected to own suite subscriptions; avoids duplicate billing code | Phase 1 |
| **D-10** | Domains | App `marketing.veyra.com`; API `api.marketing.veyra.com`; tracking `t.veyra-mail.com` (separate registrable domain); pages `veyra.site` | **As listed**; register the separate tracking/pages domains | A separate domain for customer tracking/pages isolates app cookies and reputation | Phase 3 (tracking), Phase 5 (pages) |
| **D-11** | Sales-side changes for integration | Raise requests in the Sales project for: outbound event relay, lead `external_refs`/attribution fields, inbound `lead.qualified` endpoint | **Raise them when Phase 7 is planned** (no Sales changes now, per brief) | Brief forbids modifying Sales from this project | Phase 7 |

## Accepted decisions

| Id | Decision | Accepted (17 Dec 2026) | Recorded in |
|---|---|---|---|
| D-01 | Hosting region | AWS Mumbai (`ap-south-1`) for the initial deployment, prioritising cost efficiency. The architecture stays region-independent so EU hosting and data residency can be added later without major restructuring. | [ADR-0011](decisions/ADR-0011-hosting.md), [DEPLOYMENT.md](deployment/DEPLOYMENT.md), [GLOBAL_READINESS.md](security/GLOBAL_READINESS.md) §4 |
| D-02 | Technology stack | The same TypeScript stack as VEYRA Sales wherever practical, reusing its proven patterns and conventions, while VEYRA Marketing stays independently deployable with no dependency on VEYRA Sales code. | [ADR-0002](decisions/ADR-0002-technology-stack.md) |
| D-03 | Workspaces | No separate workspaces in v1. Brands support businesses with several brands under one organization. The data model stays extensible so workspace-level separation can be added later if genuinely required. | [ADR-0012](decisions/ADR-0012-brands-now-workspaces-later.md), [ADR-0003](decisions/ADR-0003-tenant-isolation.md), [DATABASE_SCHEMA.md](database/DATABASE_SCHEMA.md) |
