# UX/UI Design Direction and Design System

VEYRA Marketing uses the **VEYRA Design System v1** defined in VEYRA Sales (`docs/design-system/README.md`, `apps/web/src/styles/tokens.css`): shared neutrals, type, spacing and component patterns, with one accent colour per application. Marketing adds the components its builders need. When both apps are live, tokens and base components move to a shared package (an ecosystem decision, not made in this repo). Until then this repo keeps its own copy of the tokens, kept in sync and noted in CHANGELOG.

## 1. Design principles

1. **Calm, structured, dense enough to work in.** Tables and lists over cards; borders over shadows; restrained colour. Status is always text + colour, never colour alone.
2. **Show consequences before actions.** Every send, publish or bulk action shows *who* is affected and *what happens* before it happens (recipient counts, exclusions, version diffs).
3. **Honest states.** "Accepted" vs "Delivered", "Opens (estimated)", "Planned" badges for unavailable features. Never simulate success.
4. **One way to do a thing.** One button, one dialog, one table, one empty state pattern across modules.
5. **Progressive depth.** Simple defaults on top (template, segment presets, playbooks); advanced options (HTML, custom events, Liquid) one click away.
6. **Builders are first-class.** The email editor, segment builder and journey canvas get the same care as list pages: keyboard support, undo/redo, autosave with version history.
7. **Global by default.** Logical CSS properties (RTL-ready), no text in images, locale-aware dates, numbers and names, 30–40% text expansion budget for translations.

## 2. Tokens

| Group | Tokens | Value |
|---|---|---|
| Neutrals (master brand) | `--n-0 … --n-900` | Shared with VEYRA Sales (cool grey, `#ffffff` … `#151920`) |
| **Accent: VEYRA Marketing** | `--accent-50` `#f3f0ff` · `--accent-100` `#e4ddff` · `--accent-500` `#7457e6` · `--accent-600` `#5f3dc4` · `--accent-700` `#4c2fa3` | Violet: distinct from Sales teal and from the semantic info blue; `--accent-600` on white is ≈ 7:1 contrast |
| Semantic | `--success-*`, `--warning-*`, `--danger-*`, `--info-*` (50 bg, 600 fg) | Shared |
| Data visualisation | `--viz-1 … --viz-8` categorical palette, colour-blind-safe, validated in light and dark; sequential ramp from accent | New in Marketing; proposed back to the shared system |
| Roles | `--bg`, `--surface`, `--surface-muted`, `--border`, `--border-strong`, `--text`, `--text-muted`, `--text-subtle`, `--focus-ring` | Shared |
| Type | Inter (self-hosted), sizes 12/13/14/16/20/24; weights 400/500/600; tabular numerals for metrics; Noto fallbacks for non-Latin scripts | Shared |
| Spacing | 4 px base: `--s-1 … --s-12` | Shared |
| Shape | `--radius-sm` 4 px, `--radius` 6 px, `--radius-lg` 10 px (canvas nodes, sheets) | `--radius-lg` new |
| Elevation | `--shadow-overlay` (dialogs, popovers), `--shadow-node` (canvas nodes while dragging) | |
| Motion | `--motion` 120 ms ease-out; canvas pan/zoom unrestricted; respects `prefers-reduced-motion` | |
| Layout | App shell: sidebar 232 px (64 px collapsed), content max 1440 px, 12-column grid with 24 px gutters; page header 56 px | |

Dark theme: planned (tokens are role-based so it is a token swap).

## 3. Components

Shared (from VEYRA v1): Button (primary, secondary, ghost, danger; loading), Field, Input, Select, Badge, Alert, Loading, EmptyState, PageHeader, Section, Table (sticky header), Dialog, Shell.

Added for Marketing (all in `packages/ui`, documented in Storybook with do/don't examples):

| Component | Purpose / rules |
|---|---|
| **DataTable** | Server-driven: cursor pagination, column chooser, saved views, bulk selection ("select all 12,431 matching" is an explicit second step), row actions menu |
| **FilterBar** | Shared by lists and reports: chips, date range with org time zone, compare period |
| **Combobox / MultiSelect** | Async search, create-new option |
| **DateTimePicker** | Shows time zone explicitly ("09:00 Europe/Berlin"); "Contact's local time" option for sends |
| **Tabs**, **Drawer** (right, 480/720 px), **Sheet** (mobile) | Drawer for quick view/edit without leaving a list |
| **Toast** | Undo for reversible actions; never for errors that need action (use Alert) |
| **ConfirmDialog** | Plain consequence statement; destructive variant; *type-to-confirm* variant for sends above threshold and deletions |
| **Checklist** | Campaign editor sections with state (incomplete, complete, warning, blocking) |
| **ReadinessPanel** | Blocking issues first, then warnings, each with a fix link |
| **StatusBadge** | One mapping for campaign, journey, message, social statuses (single source in `packages/ui/status.ts`) |
| **MetricTile** | Value, period delta, definition tooltip (from metric catalogue), "not enough data" state |
| **Chart** (line, bar, funnel) | Built on one charting library with the viz tokens; every chart has a table view |
| **ConditionBuilder** | Nested AND/OR groups; used by segments, journey conditions, exit rules; live count slot |
| **Canvas** | React Flow wrapper: node types (trigger, action, wait, condition, split, goal, exit), edge labels, minimap, validation markers, read-only "trace" mode highlighting a contact's path |
| **BlockEditor** | Content-model editor shell: block library, canvas, properties panel, device preview, undo/redo; shared by email, page and form builders |
| **Timeline** | Contact activity stream with type icons and filters |
| **EmptyState** | Explains what the object is, one primary action, link to docs; "Planned" variant for unavailable modules |
| **CodeBlock** | Copyable snippets (embed code, DNS records, API keys shown once) |
| **Loading / Skeleton / ErrorState** | Skeletons for first load; inline retry for failed fetch with request id |

## 4. Primary screens (wireframe descriptions)

**Home (command centre).** Row 1: *Needs attention* list (max 5, severity-ordered: "Journey 'Onboarding' has 12 failed steps — View failures", "Domain news.acme.com: DMARC missing — Fix"). Row 2: KPI strip (8 MetricTiles, period selector). Row 3, two columns: *Upcoming* (scheduled campaigns, approvals, posts) and *Journeys* (active, people in journeys, failures). Row 4: recent campaign performance table. Quick actions live in the global Create menu, plus an onboarding checklist for new orgs.

**Contact profile.** Header: name, primary email/phone, lifecycle stage, audience type, consent summary chips per channel. Left column: attributes (editable inline), lists, segments, tags, account. Main: Timeline with filters. Tabs: Consent (ledger with evidence), Messages, Journeys (runs with trace links).

**Campaign editor.** Two columns: left Checklist (Audience, Sender, Subject, Content, Tracking, Schedule), right live summary (recipients estimate, exclusions by reason, send time in org TZ). Content opens the BlockEditor full-screen. Footer: Save draft · Send test · Review & schedule (opens ReadinessPanel → ConfirmDialog).

**Segment builder.** Left: ConditionBuilder. Right: live count, % of audience, consent coverage, 10 sample contacts, "last refreshed". Footer: Save · Use in campaign · Use as journey trigger.

**Journey builder.** Full-screen Canvas, left node palette, right properties panel, top bar with status, version selector, Validate, Test with contact, Publish. Report mode overlays per-node counts.

**Email editor.** Left block library + saved blocks + brand kit, centre canvas (desktop/mobile/dark toggles), right properties. Personalization picker inserts tokens with fallback fields.

## 5. Interaction rules

- Autosave drafts every 5 s with "Saved" indicator; explicit Publish/Schedule for anything customer-facing.
- Confirmation only for irreversible or outward actions (send, publish, delete, bulk change > 1,000 records); undo for the rest.
- Forms validate on blur and on submit; errors linked to fields with `aria-describedby`.
- Long operations (imports, exports, segment refresh) show a progress row and notify on completion; users can leave the page.
- Keyboard: ⌘K palette, `/` focuses search, `g` + letter navigation, canvas arrow-key node navigation.

## 6. Accessibility

WCAG 2.2 AA: contrast, focus visible, target size ≥ 24 px, labels for every input, dialogs `aria-modal` with focus trap and return, charts with table alternatives, canvas operable via node list. Generated emails and landing pages are linted for alt text, heading order, link text and contrast before publish (warnings, not blocks).

## 7. Deliverables in Phase 1

Tokens file, Storybook with the components above at "v1" (DataTable, FilterBar, Dialogs, Drawer, Toast, StatusBadge, MetricTile, EmptyState, Skeleton), app shell and navigation, and visual regression snapshots. Canvas, BlockEditor and ConditionBuilder are built in the phases that need them (2, 3, 4) but against these tokens.
