# Information Architecture

## 1. Surfaces and their boundaries [Confirmed: browser SaaS only]

| Surface | Host (proposed, [Open] D-10) | Who | Auth | Layout |
|---|---|---|---|---|
| Public marketing website | `veyra.com/marketing` (owned by VEYRA web team; out of this repo for v1, a minimal page in `apps/web` route group `(public)` until then) | Prospects | None | Public layout |
| Authenticated app | `marketing.veyra.com` | Customer staff | Session cookie | App shell |
| Public runtime (customer-facing) | `go.<tracking-domain>` / `pages.veyra.site` / customer CNAMEs | Our customers' contacts | None; signed tokens for preference centre | Minimal, per brand |
| API | `api.marketing.veyra.com/v1` | Integrations | API key / OAuth (Hub) | — |

The **public runtime** (click redirects, open pixel, preference centre, unsubscribe, hosted forms, landing pages, form submit endpoints, tracking script) is deliberately separated from the app: different cookies, no app session, strict CSP, aggressive caching, and its own rate limits. It ships in `apps/web` route group `(runtime)` and `apps/api` module `public-runtime` at first, and can be split into its own deployable when traffic warrants ([ADR-0001](../decisions/ADR-0001-modular-monolith.md)).

## 2. Primary navigation [Recommendation]

```
VEYRA Marketing  [Org switcher ▾]                [Search ⌘K]  [+ Create ▾]  [? ] [Avatar]
├── Home
├── Audience
├── Campaigns
├── Journeys
├── Content
├── Forms & Pages
├── Social              (shows "Planned" badge until Phase 6)
├── Analytics
└── ───────────
    Settings
```

Changes from the brief's proposal and why:
- **Audience before Campaigns**: everything starts from the audience; it is the most visited module after Home in competitor usage patterns.
- **"Journeys" instead of "Automation"**: names the object users build; "Automation" remains the section heading in docs.
- **"Content" instead of "Content Studio"** in the nav (label length on narrow screens); the module is still called Content Studio.
- **Integrations moves into Settings → Apps & developers**: it is configured rarely. A shortcut appears on Home when nothing is connected.
- **Global Create menu**: Campaign, Journey, Segment, Form, Landing page, Contact, Import. Saves users from navigating to a module to start work.
- **Command palette (⌘K)**: search across contacts, campaigns, segments, journeys, assets, forms, pages, and run actions ("Create segment").

Unavailable modules are shown with a **Planned** badge and an explanatory empty state, never with non-working buttons [Confirmed §35].

## 3. Module hierarchy and pages

Sub-navigation appears as a left secondary list or tabs inside the module.

| Module | Sub-navigation | Key pages |
|---|---|---|
| **Home** | — | Command centre: needs attention, KPI strip, upcoming, journeys status, quick actions |
| **Audience** | Contacts · Segments · Lists · Tags · Imports · Fields · Suppression · Preference centre | Contact list (saved views), Contact profile (Overview, Timeline, Consent, Lists & segments, Journeys, Messages), Segment builder, Import wizard, Field manager |
| **Campaigns** | All · Drafts · Scheduled · Sending · Completed · Calendar · Templates | Campaign list, Campaign editor (checklist), Readiness check, Campaign report, Calendar (month/week, all channels) |
| **Journeys** | All · Active · Drafts · Playbooks | Journey list, Builder canvas, Version history, Journey report (per-node funnel), Contact trace drawer |
| **Content** | Templates · Saved blocks · Assets · Brand kits | Email editor (shared with campaign content), Asset library, Brand kit editor |
| **Forms & Pages** | Forms · Landing pages · Submissions · Domains | Form builder, Form report, Page builder, Publish settings |
| **Social** | Calendar · Queue · Drafts · Accounts | Calendar, Post composer, Account connections, Publication log |
| **Analytics** | Overview · Campaigns · Audience · Journeys · Forms & Pages · Attribution (Planned) · Saved reports · Metric definitions | Report pages with shared filter bar |
| **Settings** | Organization · Users & roles · Teams · Brands & senders · Domains & deliverability · Channels · Compliance (consent, retention, DSR) · Plan & usage · Apps & developers (API keys, webhooks, integrations, event definitions) · Audit log · Security | |

## 4. URL scheme

`/{module}/{resource}/{id}/{tab}`; org is resolved from the session, with an org slug prefix only when the user belongs to several orgs: `/o/{org_slug}/campaigns/{id}/report`. Ids are UUIDv7 in URLs. Every list state (filters, sort, page cursor) is in the query string so views are shareable.

## 5. Page hierarchy: the objects users navigate between

```mermaid
flowchart LR
  Contact -- member of --> List
  Contact -- matches --> Segment
  Segment -- targets --> Campaign
  List -- targets --> Campaign
  Campaign -- uses --> Template
  Template -- built from --> Block[Saved block]
  Form -- creates --> Contact
  Form -- triggers --> Journey
  Segment -- triggers --> Journey
  Journey -- sends --> Message
  Campaign -- sends --> Message
  Message -- produces --> Event[Timeline event]
  Event -- shows on --> Contact
  LandingPage[Landing page] -- embeds --> Form
```

Every object page links to its related objects ("Used in 3 campaigns", "Triggers 1 journey"), so a user never has to search for dependencies.

## 6. Key flows (screens in order)

**Campaign (J2):** Campaigns → + New → Name & objective (modal) → Campaign editor checklist [Audience ✓] [Sender ✓] [Subject ✓] [Content ✓] [Tracking ✓] [Schedule] → Readiness check panel → Launch dialog → Campaign report (live while sending).

**Segment (J3):** Audience → Segments → + New → Builder (conditions left, live count + 10 sample contacts right) → Save → "Use in campaign" / "Use as journey trigger".

**Journey (J4):** Journeys → + New → Start from playbook or blank → Trigger picker → Canvas → Validate (issues list) → Test with contact → Publish (diff vs previous version) → Journey report.

**Form (FRM):** Forms & Pages → + New form → Fields → Consent → After submit (message/redirect, list, tags, double opt-in) → Publish → Embed code / hosted link → Submissions.

## 7. Responsive behaviour

- ≥ 1280 px: sidebar expanded, two-pane layouts (list + detail drawer).
- 768–1279 px: sidebar collapsed to icons; drawers become full-width sheets.
- < 768 px: bottom-sheet navigation; read-oriented (reports, approvals, contact lookup, pause a campaign). Builders (email, journey, page) show a "best on a larger screen" note but remain usable for small edits.
