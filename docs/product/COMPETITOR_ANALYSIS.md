# Competitor Analysis

Researched 17 Dec 2026 from vendor pricing pages and recent reviews (sources at the end). Prices are USD list prices, change often, and should be re-checked before any pricing decision. Vendor-written comparisons (for example Benchmark on Mailchimp) are flagged where used.

## 1. Summary table

| Product | Positioning | Audience model | Automation | Channels | Pricing model (entry) | Strongest at | Weakest at |
|---|---|---|---|---|---|---|---|
| **HubSpot Marketing Hub** | All-in-one marketing on HubSpot's CRM | CRM records; billed by *marketing contacts* | Strong workflows in Professional+; journey automation in Enterprise | Email, social, ads, SMS add-on, chat | Free; Starter ~$9–15/seat/mo; Professional ~$800/mo + $3,000 onboarding; Enterprise ~$3,600/mo + $7,000 onboarding | Breadth, CRM integration, reporting, ecosystem | Steep price cliff from Starter to Professional; complexity; lock-in |
| **Mailchimp** | Email marketing for small businesses | Audiences (lists); a contact in two audiences is billed twice | Customer journeys; limited branching on lower plans | Email, SMS add-on, social posting basics | Essentials ~$13/mo, Standard ~$20/mo at 500 contacts; Premium from $350/mo | Ease of first campaign, templates, brand recognition | Billing counts unsubscribed contacts unless archived; list silos; frequent price changes; ownership change announced Nov 2026 |
| **ActiveCampaign** | Marketing automation for SMBs | Contacts + tags + custom objects (Enterprise) | Best-in-class SMB automation builder; Starter limited to 5 actions per automation | Email; SMS, WhatsApp and CRM as add-ons | Starter → Plus → Pro → Enterprise, tiered by contacts and sends (1,000 contacts: 10k–15k sends/mo) | Automation depth, goals, conditional content | UI density, feature gating across four plans, add-on sprawl |
| **Customer.io** | Behaviour-driven messaging for product teams | People + events + objects; anonymous profiles | Powerful journeys on events and objects; LLM actions | Email, push, in-app, SMS, WhatsApp, Slack, LINE | Flex: pay-as-you-go ($0.02/active profile over 250, $0.55/1k emails); Premium from $1,000/mo yearly | Event model, data pipelines, developer experience | Needs engineering to instrument; marketer-unfriendly; expensive at scale |
| **Brevo** (ex-Sendinblue) | Affordable multi-channel for SMBs, EU-based | Unlimited contacts; billed by emails sent | Workflows on Business and above | Email, SMS, WhatsApp, chat, CRM | Free (300/day); Starter from $9/mo (20k emails); Business from $18/mo | Price, unlimited contacts, GDPR posture | Shallower analytics and automation; SMS/WhatsApp credits extra |
| **Buffer** | Social publishing for small teams | n/a (social accounts) | None (queue + approvals) | 11 networks via official APIs; some formats are "reminders only" | Free (3 channels); Essentials $6/channel/mo; Team $12/channel/mo | Calendar and queue UX, honesty about API limits | Not a marketing platform: no audience or email |
| **Klaviyo** (additional) | E-commerce CDP + email/SMS | Profiles + events, deep Shopify data | Strong flows, predictive analytics | Email, SMS, push | Billed by active profiles | Revenue attribution for e-commerce | E-commerce-centric; costly as lists grow |
| **Kit / MailerLite / Zoho Campaigns** (additional) | Creator / low-cost email | Subscribers + tags | Simple visual automations | Email mainly | Low entry prices | Simplicity, price | Limited segmentation and analytics depth |

## 2. Capability comparison (what VEYRA should adopt, improve, avoid or differentiate)

| Area | What the market does well | Adopt | Improve | Avoid | Differentiate |
|---|---|---|---|---|---|
| **Information architecture** | HubSpot groups by job (Marketing, Content, Reporting); Mailchimp keeps top level small | Small, job-oriented top nav; global "Create" | Contextual sub-nav inside modules instead of mega-menus | HubSpot's deep menus and settings sprawl | Home as an action-centre, not a chart wall |
| **Campaign workflow** | Mailchimp's checklist-style campaign page where each section turns green | Single-page checklist (audience, sender, subject, content, tracking, schedule) with completion state | Add a **send readiness check** with real blocking rules | Multi-page wizards that lose state | Audience size + consent coverage + suppression counts shown *before* launch, confirmation by typing the audience size for large sends |
| **Email editor** | Drag-and-drop blocks, saved blocks, mobile preview | Block editor with rows/columns, saved blocks, brand kit | Dark-mode preview, accessibility lint (alt text, contrast) | Free-form HTML as the default | One block model shared with landing pages |
| **Audience model** | Customer.io's people + events; ActiveCampaign's tags + fields | Contacts with identifiers, attributes, tags, events | Separate *consent per channel and purpose* | Mailchimp's separate audiences that duplicate people | One profile, many lists, dynamic segments, never billed twice |
| **Segmentation** | Nested AND/OR on fields, events and engagement | Nested groups, event counts within windows, engagement | Live estimated count and sample contacts while building | Unbounded real-time evaluation on page load | Segment *membership history* (entered/exited) usable as journey triggers |
| **Automation** | ActiveCampaign goals and branching; Customer.io event triggers | Triggers, waits, if/else, multi-split, goals, exit rules | Version snapshots, per-contact trace, test with a sample contact | Silent behaviour changes when editing a live flow | Journey "health" (stuck/failed counts) in the command centre |
| **Deliverability** | Postmark-grade separation of streams; HubSpot domain wizard | Guided SPF/DKIM/DMARC setup, suppression lists | Pre-send blocking checks; automatic pause on spikes | Reporting "delivered" on API acceptance | Honest metrics: accepted vs delivered vs estimated opens |
| **Social** | Buffer's calendar, queue and approvals; clear "reminder only" formats | Calendar, drafts, approvals, per-network constraints | Link social posts to campaigns for unified reporting | Scraping or unofficial APIs, simulated publishing | Social as a channel of the same campaign |
| **Analytics** | HubSpot attribution (Enterprise only) | Campaign, audience, journey and form reports with definitions | Metric definitions visible in-product (hover) | Vanity charts | Attribution model data from day one; revenue when VEYRA Sales connects |
| **Developer experience** | Customer.io APIs, Segment-style track/identify | REST + OpenAPI, track/identify endpoints, signed webhooks | Sandbox org and test provider out of the box | Undocumented rate limits | Same envelope and contracts across VEYRA apps |
| **Pricing** | Brevo's unlimited contacts; Customer.io usage pricing | Transparent tiers, usage-based channels | Plans that don't cliff (no $800 jump) | Billing unsubscribed/duplicate contacts; mandatory onboarding fees | "Pay for marketable contacts" principle (accepted, D-08) |

## 3. Pricing and packaging implications for VEYRA [Recommendation]

The market splits into **cheap and shallow** (Mailchimp, Brevo, MailerLite: $9–$20/month) and **deep and expensive** (HubSpot Professional at ~$800/month plus onboarding; Customer.io Premium from $1,000/month). ActiveCampaign sits between but gates automation depth across four plans. The gap VEYRA can own is **real lifecycle automation and attribution at SMB prices**.

Suggested packaging (to validate with customers; not a commitment):

| Plan | Who | Includes | Price anchor |
|---|---|---|---|
| Free | Evaluation | 500 marketable contacts, 2,500 sends/month, VEYRA footer, 1 journey | $0 |
| Growth | Founder-marketer | Full email, forms, segments, 5 journeys, 3 users | ~$19–29/mo at 1k contacts |
| Pro | Marketing team | Unlimited journeys, approvals, A/B, custom roles, API, social | ~$79–149/mo at 5k contacts |
| Business | Growing company | SSO (via Hub), attribution, Sales integration, dedicated IP option, audit export | ~$399+/mo |

Usage-based: SMS, WhatsApp, AI credits and dedicated IPs billed at cost-plus. These require billing infrastructure that is out of Phase 0 scope; Phase 1 builds *entitlements and usage metering* so plans can be enforced later.

## 4. Strategic risks seen in the market

- **Deliverability is the product.** Every competitor invests heavily in it; a shared-IP platform with weak tenant vetting gets blocklisted. → ADR-0010 and SECURITY §Sending abuse.
- **Social API economics.** X now charges per API call (about $0.015 per post created, $0.20 for a post with a URL); Meta, LinkedIn and TikTok require app review. Social publishing is a cost and approval problem before it is an engineering problem. → Phase 6, network by network.
- **Price competition at the low end.** Do not compete with Brevo on price per email; compete on outcomes (journeys, attribution, suite integration).
- **AI parity.** Every vendor now ships AI copy tools. Differentiate on *grounded* assistance (uses the org's real performance data) and on safety (no autonomous sending).

## Sources

- HubSpot Marketing Hub pricing: https://blog.hubspot.com/marketing/hubspot-marketing-hub-pricing and https://www.hubspot.com/pricing/marketing
- Mailchimp pricing (via a competitor's article, Benchmark Email, Nov 2026): https://www.benchmarkemail.com/blog/mailchimp-pricing/ ; vendor page https://mailchimp.com/pricing/marketing/
- ActiveCampaign plan limits: https://www.activecampaign.com/pricing.md
- Customer.io pricing: https://customer.io/pricing.md
- Brevo pricing summary: https://dev.to/techsifted/brevo-pricing-2026-every-plan-explained-with-the-hidden-costs-4oe3 ; vendor page https://www.brevo.com/pricing/
- Buffer pricing and supported networks: https://buffer.com/pricing.md
- X API pay-per-use pricing: https://docs.x.com/x-api/getting-started/pricing.md
- Gmail/Yahoo bulk sender requirements: https://bird.com/docs/knowledge-base/deliverability/gmail-yahoo-requirements
