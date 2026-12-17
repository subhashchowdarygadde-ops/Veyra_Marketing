# VEYRA Marketing: Product Vision and Positioning

## What it is

**VEYRA Marketing** is the marketing and customer engagement application of the VEYRA suite. It is a browser-based, multi-tenant SaaS product at `marketing.veyra.com` (domain [Open] D-10) where a business plans, creates, sends, automates and measures its marketing from one place, on one audience record.

**Promise [Confirmed]:** *One platform to plan marketing, engage audiences, generate leads and measure growth.*

**Positioning statement [Recommendation]:**
For startups and growing businesses anywhere in the world that run marketing across a patchwork of email, forms, social and spreadsheet tools, VEYRA Marketing is the engagement platform where every contact, consent, message and conversion lives on one timeline, so a small team can run lifecycle marketing that used to need an enterprise suite, and can prove what it produced. Unlike HubSpot, it does not need a five-figure annual commitment to get real automation; unlike Mailchimp and Brevo, its audience model, journeys and analytics are built for lifecycle marketing rather than newsletters; and unlike Customer.io, a marketer can use it without an engineer.

## Who it serves

| Persona | Company | Job to be done | What they need first |
|---|---|---|---|
| **Founder-marketer** ("Maya") | 2–15 people, B2B SaaS or services | "Turn website visitors into demos without learning five tools." | Forms, a welcome journey, a monthly newsletter, simple numbers |
| **Marketing generalist** ("Omar") | 15–100 people, B2B or B2C | "Run campaigns and nurture flows, and show my CEO what worked." | Segments, campaigns, journeys, campaign reports, approvals |
| **Lifecycle / growth marketer** ("Lena") | 50–500 people, product-led SaaS or e-commerce | "Message users based on what they do in the product." | Custom events via API, behavioural segments, multi-branch journeys, frequency caps |
| **Developer / ops** ("Dev") | Any | "Send product events and sync contacts reliably." | API keys, event ingestion API, webhooks, OpenAPI, sandbox |
| **Agency or multi-brand marketer** | Later | "Run several brands with separate senders and assets." | Brands now; workspaces later ([Open] D-03) |

Secondary users: content editors (write, cannot send), analysts (read reports), sales reps (see marketing timeline through VEYRA Sales).

## Problems it solves

1. **Fragmented data.** Leads sit in a form tool, subscribers in an email tool, events in analytics, deals in a CRM. → One contact record with identifiers, consent, activity and source in one place.
2. **Automation is either too simple or too technical.** Newsletter tools offer linear autoresponders; developer platforms need engineers. → A visual journey builder with real branching, waits, goals and exit rules that a marketer can publish safely.
3. **Unclear results.** Open rates are unreliable and revenue is invisible. → Clicks, conversions and goals as primary metrics; revenue attribution once VEYRA Sales (or another CRM) sends conversion events.
4. **Compliance anxiety across countries.** → A consent ledger per channel and purpose, preference centre, suppression that every send path respects, and data-subject request tooling. (The product supports compliance; it does not certify it.)
5. **Deliverability surprises.** → Guided domain authentication, pre-send checks and automatic protection on bounce and complaint spikes.
6. **Price cliffs.** → Transparent packaging that does not bill for unsubscribed contacts ([Open] D-08).

## Core differentiators

| Differentiator | What makes it real (not a slogan) | Phase |
|---|---|---|
| **Unified customer timeline** | Every module writes typed events for a contact; the profile reads one chronological stream | 2 |
| **Marketing command centre** (Home) | "Needs attention" items computed from real signals (failed journey steps, domain issues, bounce spikes, conversion drops) with a next action | 3–4, grows each phase |
| **Send readiness check** | Before launch: audience size vs intended, consent coverage, domain authentication, link check, spam-trigger lint, test send done | 3 |
| **Journeys marketers can trust** | Immutable published versions, per-contact execution trace, dry-run against a sample contact | 4 |
| **Campaign-to-revenue** | Attribution touchpoints stored from day one; revenue appears only when real conversion data arrives | 7 (data model in 2–3) |
| **Explainable marketing health** | Each sub-score shows its inputs and thresholds; no opaque number | 7 |
| **Assisted, never autonomous, AI** | Drafts and proposals that a human edits and approves; every AI action is logged and metered | 6–7 |
| **VEYRA suite fit** | Lead hand-off to VEYRA Sales, shared identity through VEYRA Hub, common design system | 7 / Hub |

## What VEYRA Marketing is not (v1)

- Not a CRM. Deals, pipelines and invoices belong to VEYRA Sales; Marketing hands over qualified leads.
- Not a transactional email API for developers (password resets, receipts). Transactional category exists for journey messages that need it, but a developer-facing transactional API is a later decision.
- Not an ad-buying tool. Ads integrations (audience sync, lead-ad import) are Phase 7+.
- Not a website CMS. Landing pages yes; a full multi-page website builder no.
- Not a desktop or native app. Browser only, responsive; PWA optional later [Confirmed].

## Success measures for the product (first 12 months after launch)

| Measure | Target (initial, to be revisited) |
|---|---|
| Time from sign-up to first authenticated domain + first campaign sent | < 1 day median |
| Customers with ≥ 1 live journey after 30 days | ≥ 40% |
| Platform-wide hard-bounce rate | < 2% |
| Platform-wide complaint rate | < 0.1% |
| Campaign dispatch: accepted by provider for a 100k audience | < 30 min at default limits |
| Monthly logo churn | < 3% |
