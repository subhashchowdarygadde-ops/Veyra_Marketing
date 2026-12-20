"use client";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  BLOCK_TARGETS,
  FONT_STACKS,
  SOCIAL_NETWORKS,
  VARIABLES,
  customFieldPath,
  defaultBlock,
  newSection,
  withFreshIds,
  type Block,
  type BlockType,
  type BrandKit,
  type ContentTarget,
  type EmailDocument,
  type FontKey,
  type Section,
} from "@veyra-marketing/content-model";
import DOMPurify from "dompurify";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Badge, ErrorAlert, Field } from "@/components/ui";
import {
  ApiError,
  get,
  post,
  uploadFile,
  type Asset,
  type ContentIssue,
  type CustomField,
  type EmailPreview,
  type Form,
  type SavedSection,
} from "@/lib/api";
import { useAction, useLoad } from "@/lib/use-async";

/**
 * Block email editor (ADR-0009): sections of columns holding blocks. Blocks are added from the
 * palette by dragging or by clicking (keyboard), reordered by dragging or with the move buttons, and
 * edited in the side panel. The canvas shows an outline; Preview renders the real email on the server.
 */

export interface EditorValue {
  subject: string;
  preheader: string;
  document: EmailDocument;
}

type Selection = { kind: "block"; id: string } | { kind: "section"; id: string } | { kind: "settings" };

const BLOCK_LABELS: Record<BlockType, string> = {
  heading: "Heading",
  text: "Text",
  button: "Button",
  image: "Image",
  logo: "Logo",
  social: "Social links",
  divider: "Divider",
  spacer: "Spacer",
  html: "Custom HTML",
  footer: "Footer",
  form: "Form",
};
const PALETTE: BlockType[] = [
  "heading",
  "text",
  "button",
  "image",
  "logo",
  "social",
  "divider",
  "spacer",
  "footer",
  "form",
  "html",
];
const FONT_LABELS: Record<FontKey, string> = {
  system: "System sans-serif",
  arial: "Arial",
  georgia: "Georgia",
  verdana: "Verdana",
  trebuchet: "Trebuchet MS",
  courier: "Courier New",
};

// ------------------------------------------------------------------ document helpers

function locate(doc: EmailDocument, blockId: string) {
  for (const [si, s] of doc.sections.entries())
    for (const [ci, c] of s.columns.entries()) {
      const bi = c.blocks.findIndex((b) => b.id === blockId);
      if (bi >= 0) return { si, ci, bi };
    }
  return null;
}

function locateColumn(doc: EmailDocument, columnId: string) {
  for (const [si, s] of doc.sections.entries()) {
    const ci = s.columns.findIndex((c) => c.id === columnId);
    if (ci >= 0) return { si, ci };
  }
  return null;
}

/** The block, section or settings an issue path points at (document.sections.0.columns.1.blocks.2). */
function selectionForPath(doc: EmailDocument, path: string): Selection | null {
  const m = /^document\.sections\.(\d+)(?:\.columns\.(\d+)\.blocks\.(\d+))?/.exec(path);
  if (!m) return null;
  const section = doc.sections[Number(m[1])];
  if (!section) return null;
  if (m[2] === undefined) return { kind: "section", id: section.id };
  const block = section.columns[Number(m[2])]?.blocks[Number(m[3])];
  return block ? { kind: "block", id: block.id } : null;
}

const plainText = (html: string) => {
  if (typeof DOMParser === "undefined") return "";
  // An inert document: nothing in it runs or loads.
  return new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";
};

// ------------------------------------------------------------------ editor

/** The block or column under the pointer; the nearest one when the pointer is between them. */
const collision: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  if (within.length === 0) return closestCenter(args);
  // Prefer a block over the column that contains it, so a drop lands before that block.
  const block = within.find((c) => !String(c.id).startsWith("col:"));
  return block ? [block] : within;
};

export function EmailEditor({
  value,
  onChange,
  brandId,
  kit,
  issues,
  readOnly,
  target = "email",
  preview,
}: {
  value: EditorValue;
  onChange: (v: EditorValue) => void;
  brandId: string;
  kit: BrandKit;
  issues: ContentIssue[];
  readOnly: boolean;
  /** Emails (subject, preview text, footer) or landing pages (forms, wider layouts, no personalization). */
  target?: ContentTarget;
  /** Replaces the email preview (landing pages show their own). */
  preview?: ReactNode;
}) {
  const noun = target === "email" ? "email" : "page";
  const palette = PALETTE.filter((t) => BLOCK_TARGETS[t].includes(target));
  const [selection, setSelection] = useState<Selection | null>(null);
  const [tab, setTab] = useState<"design" | "preview">("design");
  const doc = value.document;
  const fields = useCustomFields();
  const variables = useMemo(
    () => [
      ...VARIABLES.map((v) => ({ path: v.path, label: v.label })),
      ...fields.map((f) => ({ path: customFieldPath(f.key), label: f.label })),
    ],
    [fields],
  );

  const setDoc = (fn: (d: EmailDocument) => void) => {
    const next = structuredClone(doc);
    fn(next);
    onChange({ ...value, document: next });
  };

  const selectedBlock = selection?.kind === "block" ? locate(doc, selection.id) : null;
  const selectedSectionIndex =
    selection?.kind === "section"
      ? doc.sections.findIndex((s) => s.id === selection.id)
      : selectedBlock
        ? selectedBlock.si
        : -1;

  /** Where a clicked palette item goes: after the selected block, or at the end of the selection's column. */
  function insertBlock(type: BlockType) {
    const block = defaultBlock(type, kit);
    setDoc((d) => {
      const at = selection?.kind === "block" ? locate(d, selection.id) : null;
      if (at) d.sections[at.si]!.columns[at.ci]!.blocks.splice(at.bi + 1, 0, block);
      else {
        const si = selection?.kind === "section" ? d.sections.findIndex((s) => s.id === selection.id) : -1;
        const section = d.sections[si >= 0 ? si : d.sections.length - 1];
        if (section) section.columns[0]!.blocks.push(block);
        else d.sections.push(newSection(1, [block]));
      }
    });
    setSelection({ kind: "block", id: block.id });
  }

  function addSection(columns: number, from?: Section) {
    const section = from ? withFreshIds(from) : newSection(columns);
    setDoc((d) => {
      const at = selectedSectionIndex >= 0 ? selectedSectionIndex + 1 : d.sections.length;
      d.sections.splice(at, 0, section);
    });
    setSelection({ kind: "section", id: section.id });
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function onDragEnd(e: DragEndEvent) {
    const activeId = String(e.active.id);
    const overId = e.over ? String(e.over.id) : null;
    if (!overId) return;
    setDoc((d) => {
      let target: { si: number; ci: number; bi: number } | null = null;
      if (overId.startsWith("col:")) {
        const c = locateColumn(d, overId.slice(4));
        if (c) target = { ...c, bi: d.sections[c.si]!.columns[c.ci]!.blocks.length };
      } else target = locate(d, overId);
      if (!target) return;
      const column = d.sections[target.si]!.columns[target.ci]!;
      if (activeId.startsWith("new:")) {
        const block = defaultBlock(activeId.slice(4) as BlockType, kit);
        column.blocks.splice(target.bi, 0, block);
        return;
      }
      const from = locate(d, activeId);
      if (!from) return;
      if (from.si === target.si && from.ci === target.ci) {
        column.blocks = arrayMove(column.blocks, from.bi, Math.min(target.bi, column.blocks.length - 1));
      } else {
        const [moved] = d.sections[from.si]!.columns[from.ci]!.blocks.splice(from.bi, 1);
        column.blocks.splice(target.bi, 0, moved!);
      }
    });
  }

  const issuesFor = (id: string) =>
    issues.filter((i) => {
      const s = selectionForPath(doc, i.path);
      return s && s.kind !== "settings" && s.id === id;
    });

  return (
    <div className="email-editor">
      {target === "email" && (
        <div className="grid-2">
          <Field
            label="Subject line"
            name="subject"
            hint="Up to 200 characters. Personalise with Insert variable."
          >
            <div className="row">
              <input
                id="subject"
                value={value.subject}
                maxLength={200}
                disabled={readOnly}
                onChange={(e) => onChange({ ...value, subject: e.target.value })}
              />
              {!readOnly && (
                <VariablePicker
                  label="Insert variable into subject"
                  variables={variables}
                  onPick={(v) => onChange({ ...value, subject: `${value.subject}${v}` })}
                />
              )}
            </div>
          </Field>
          <Field label="Preview text" name="preheader" hint="Shown after the subject in most inboxes.">
            <input
              id="preheader"
              value={value.preheader}
              maxLength={200}
              disabled={readOnly}
              onChange={(e) => onChange({ ...value, preheader: e.target.value })}
            />
          </Field>
        </div>
      )}

      <IssueList issues={issues} onGo={(path) => setSelection(selectionForPath(doc, path))} />

      <div className="tabs" role="tablist">
        <button className="tab" role="tab" aria-selected={tab === "design"} onClick={() => setTab("design")}>
          Design
        </button>
        <button
          className="tab"
          role="tab"
          aria-selected={tab === "preview"}
          onClick={() => setTab("preview")}
        >
          Preview
        </button>
      </div>

      {tab === "preview" ? (
        (preview ?? <PreviewPanel value={value} brandId={brandId} />)
      ) : (
        <DndContext sensors={sensors} collisionDetection={collision} onDragEnd={onDragEnd}>
          <div className="editor-grid">
            {!readOnly && (
              <aside className="editor-palette" aria-label="Add content">
                <h2>Blocks</h2>
                <p className="small muted">Drag into the {noun}, or click to add after the selected block.</p>
                <div className="palette-items">
                  {palette.map((t) => (
                    <PaletteItem key={t} type={t} onAdd={() => insertBlock(t)} />
                  ))}
                </div>
                <h2>Layouts</h2>
                <div className="palette-items">
                  {[1, 2, 3].map((n) => (
                    <button key={n} className="btn btn-sm" onClick={() => addSection(n)}>
                      {n === 1 ? "1 column" : `${n} columns`}
                    </button>
                  ))}
                </div>
                <SavedSections brandId={brandId} onInsert={(s) => addSection(1, s)} />
                <button className="btn btn-ghost btn-sm" onClick={() => setSelection({ kind: "settings" })}>
                  {target === "email" ? "Email settings" : "Page settings"}
                </button>
              </aside>
            )}

            <div
              className="editor-canvas"
              style={{ background: doc.settings.background_color }}
              aria-label="Email layout"
            >
              <div
                className="canvas-body"
                style={{
                  maxWidth: doc.settings.width,
                  fontFamily: FONT_STACKS[doc.settings.font],
                  color: doc.settings.text_color,
                }}
              >
                {doc.sections.length === 0 && (
                  <p className="empty">This email is empty. Add a layout or a block from the left.</p>
                )}
                {doc.sections.map((s, si) => (
                  <section
                    key={s.id}
                    className={`canvas-section${selection?.kind === "section" && selection.id === s.id ? " selected" : ""}`}
                    style={{
                      background: s.background_color ?? doc.settings.content_background_color,
                      padding: `${s.padding}px 0`,
                    }}
                    aria-label={`Section ${si + 1}`}
                  >
                    <div className="section-bar">
                      <button
                        className="link-button small"
                        onClick={() => setSelection({ kind: "section", id: s.id })}
                      >
                        Section {si + 1}
                        {s.columns.length > 1 ? ` · ${s.columns.length} columns` : ""}
                      </button>
                      {!readOnly && (
                        <span className="row">
                          <IconButton
                            label={`Move section ${si + 1} up`}
                            disabled={si === 0}
                            onClick={() =>
                              setDoc((d) => void (d.sections = arrayMove(d.sections, si, si - 1)))
                            }
                          >
                            ↑
                          </IconButton>
                          <IconButton
                            label={`Move section ${si + 1} down`}
                            disabled={si === doc.sections.length - 1}
                            onClick={() =>
                              setDoc((d) => void (d.sections = arrayMove(d.sections, si, si + 1)))
                            }
                          >
                            ↓
                          </IconButton>
                          <IconButton
                            label={`Delete section ${si + 1}`}
                            onClick={() => {
                              setDoc((d) => void d.sections.splice(si, 1));
                              setSelection(null);
                            }}
                          >
                            ×
                          </IconButton>
                        </span>
                      )}
                    </div>
                    <div className="canvas-columns">
                      {s.columns.map((c) => (
                        <CanvasColumn key={c.id} id={c.id}>
                          <SortableContext
                            items={c.blocks.map((b) => b.id)}
                            strategy={verticalListSortingStrategy}
                          >
                            {c.blocks.length === 0 && (
                              <p className="small muted drop-hint">Drop blocks here</p>
                            )}
                            {c.blocks.map((b) => (
                              <CanvasBlock
                                key={b.id}
                                block={b}
                                kit={kit}
                                readOnly={readOnly}
                                selected={selection?.kind === "block" && selection.id === b.id}
                                hasIssues={issuesFor(b.id).length > 0}
                                onSelect={() => setSelection({ kind: "block", id: b.id })}
                                onMove={(delta) =>
                                  setDoc((d) => {
                                    const at = locate(d, b.id)!;
                                    const col = d.sections[at.si]!.columns[at.ci]!;
                                    const to = at.bi + delta;
                                    if (to >= 0 && to < col.blocks.length)
                                      col.blocks = arrayMove(col.blocks, at.bi, to);
                                  })
                                }
                                onDuplicate={() =>
                                  setDoc((d) => {
                                    const at = locate(d, b.id)!;
                                    d.sections[at.si]!.columns[at.ci]!.blocks.splice(
                                      at.bi + 1,
                                      0,
                                      withFreshIds(b),
                                    );
                                  })
                                }
                                onDelete={() => {
                                  setDoc((d) => {
                                    const at = locate(d, b.id)!;
                                    d.sections[at.si]!.columns[at.ci]!.blocks.splice(at.bi, 1);
                                  });
                                  setSelection(null);
                                }}
                              />
                            ))}
                          </SortableContext>
                        </CanvasColumn>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </div>

            <aside className="editor-panel" aria-label="Properties">
              {selection?.kind === "block" && selectedBlock ? (
                <BlockPanel
                  key={selection.id}
                  block={doc.sections[selectedBlock.si]!.columns[selectedBlock.ci]!.blocks[selectedBlock.bi]!}
                  issues={issuesFor(selection.id)}
                  kit={kit}
                  brandId={brandId}
                  variables={variables}
                  readOnly={readOnly}
                  onChange={(b) =>
                    setDoc((d) => {
                      const at = locate(d, b.id);
                      if (at) d.sections[at.si]!.columns[at.ci]!.blocks[at.bi] = b;
                    })
                  }
                />
              ) : selection?.kind === "section" && selectedSectionIndex >= 0 ? (
                <SectionPanel
                  key={selection.id}
                  section={doc.sections[selectedSectionIndex]!}
                  brandId={brandId}
                  readOnly={readOnly}
                  onChange={(s) => setDoc((d) => void (d.sections[selectedSectionIndex] = s))}
                />
              ) : selection?.kind === "settings" ? (
                <SettingsPanel
                  target={target}
                  settings={doc.settings}
                  readOnly={readOnly}
                  onChange={(settings) => setDoc((d) => void (d.settings = settings))}
                />
              ) : (
                <p className="small muted">
                  Select a block or a section to edit it, or open {target === "email" ? "Email" : "Page"}{" "}
                  settings for width, colours and font.
                </p>
              )}
            </aside>
          </div>
        </DndContext>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ canvas

function PaletteItem({ type, onAdd }: { type: BlockType; onAdd: () => void }) {
  const { attributes, listeners, setNodeRef, transform } = useDraggable({ id: `new:${type}` });
  return (
    <button
      ref={setNodeRef}
      className="btn btn-sm palette-item"
      style={{ transform: CSS.Translate.toString(transform) }}
      onClick={onAdd}
      {...listeners}
      {...attributes}
      aria-label={`Add ${BLOCK_LABELS[type]} block`}
    >
      {BLOCK_LABELS[type]}
    </button>
  );
}

function CanvasColumn({ id, children }: { id: string; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${id}` });
  return (
    <div ref={setNodeRef} className={`canvas-column${isOver ? " over" : ""}`}>
      {children}
    </div>
  );
}

function CanvasBlock({
  block,
  kit,
  selected,
  hasIssues,
  readOnly,
  onSelect,
  onMove,
  onDuplicate,
  onDelete,
}: {
  block: Block;
  kit: BrandKit;
  selected: boolean;
  hasIssues: boolean;
  readOnly: boolean;
  onSelect: () => void;
  onMove: (delta: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: block.id,
    disabled: readOnly,
  });
  return (
    <div
      ref={setNodeRef}
      className={`canvas-block${selected ? " selected" : ""}${hasIssues ? " has-issues" : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
    >
      <div className="block-bar">
        {!readOnly && (
          <span
            className="drag-handle"
            {...listeners}
            {...attributes}
            aria-label={`Drag ${BLOCK_LABELS[block.type]} block`}
          >
            ⠿
          </span>
        )}
        <button className="link-button small" onClick={onSelect} aria-pressed={selected}>
          {BLOCK_LABELS[block.type]}
          {hasIssues ? " · needs attention" : ""}
        </button>
        {!readOnly && (
          <span className="row block-actions">
            <IconButton label="Move block up" onClick={() => onMove(-1)}>
              ↑
            </IconButton>
            <IconButton label="Move block down" onClick={() => onMove(1)}>
              ↓
            </IconButton>
            <IconButton label="Duplicate block" onClick={onDuplicate}>
              ⧉
            </IconButton>
            <IconButton label="Delete block" onClick={onDelete}>
              ×
            </IconButton>
          </span>
        )}
      </div>
      <div className="block-content" onClick={onSelect}>
        <BlockSummary block={block} kit={kit} />
      </div>
    </div>
  );
}

function BlockSummary({ block: b, kit }: { block: Block; kit: BrandKit }) {
  switch (b.type) {
    case "heading": {
      const size = { 1: 24, 2: 20, 3: 17 }[b.level];
      return (
        <div style={{ fontSize: size, fontWeight: 700, textAlign: b.align, color: b.color ?? undefined }}>
          {b.text || <span className="muted">Empty heading</span>}
        </div>
      );
    }
    case "text":
      return (
        <div style={{ textAlign: b.align }}>
          {plainText(b.html).slice(0, 300) || <span className="muted">Empty text</span>}
        </div>
      );
    case "button":
      return (
        <div style={{ textAlign: b.align }}>
          <span
            className="canvas-button"
            style={{ background: b.background_color ?? kit.primary_color, color: b.text_color ?? "#ffffff" }}
          >
            {b.label || "Button"}
          </span>
        </div>
      );
    case "image":
      return (
        <div style={{ textAlign: b.align }}>
          {b.file_id ? (
            <img
              src={`/api/v1/files/${b.file_id}/content`}
              alt={b.alt}
              style={{ maxWidth: "100%", width: b.width ?? undefined }}
            />
          ) : b.src ? (
            <span className="small mono">{b.src}</span>
          ) : (
            <span className="muted">No image chosen</span>
          )}
        </div>
      );
    case "logo":
      return (
        <div style={{ textAlign: b.align }}>
          {kit.logo_file_id ? (
            <img
              src={`/api/v1/files/${kit.logo_file_id}/content`}
              alt="Brand logo"
              style={{ width: b.width, maxWidth: "100%" }}
            />
          ) : (
            <span className="muted">No logo in the brand kit yet</span>
          )}
        </div>
      );
    case "social":
      return (
        <div style={{ textAlign: b.align }} className="small">
          {kit.social_links.length ? (
            kit.social_links.map((l, i) => (
              <span key={`${l.network}-${i}`}>
                {i > 0 && " · "}
                <span style={{ color: kit.primary_color, textDecoration: "underline" }}>
                  {SOCIAL_NETWORKS[l.network]}
                </span>
              </span>
            ))
          ) : (
            <span className="muted">No social links in the brand kit yet</span>
          )}
        </div>
      );
    case "divider":
      return <hr style={{ border: 0, borderTop: `${b.thickness}px solid ${b.color ?? "#e5e7eb"}` }} />;
    case "spacer":
      return (
        <div className="small muted" style={{ height: Math.min(b.height, 80) }}>
          Space · {b.height}px
        </div>
      );
    case "html":
      return <div className="small mono">{plainText(b.html).slice(0, 200) || "Custom HTML"}</div>;
    case "footer":
      return (
        <div className="small muted" style={{ textAlign: b.align }}>
          {b.text ? `${b.text} · ` : ""}Brand footer and address · Unsubscribe · Manage preferences
        </div>
      );
    case "form":
      return (
        <div className="canvas-form" style={{ textAlign: b.align }}>
          <span className="small muted">{b.form_id ? "Form: shown here on the page" : "No form chosen"}</span>
        </div>
      );
  }
}

// ------------------------------------------------------------------ panels

function BlockPanel({
  block,
  issues,
  kit,
  brandId,
  variables,
  readOnly,
  onChange,
}: {
  block: Block;
  issues: ContentIssue[];
  kit: BrandKit;
  brandId: string;
  variables: { path: string; label: string }[];
  readOnly: boolean;
  onChange: (b: Block) => void;
}) {
  const set = <K extends keyof Block>(k: K, v: Block[K]) => onChange({ ...block, [k]: v } as Block);
  const id = (k: string) => `block-${k}`;
  const align = "align" in block && (
    <Field label="Alignment" name={id("align")}>
      <select
        id={id("align")}
        value={block.align}
        disabled={readOnly}
        onChange={(e) => onChange({ ...block, align: e.target.value } as Block)}
      >
        <option value="left">Left</option>
        <option value="center">Centre</option>
        <option value="right">Right</option>
      </select>
    </Field>
  );
  const link = (label: string, value: string | null | undefined, k: "url", hint?: string) => (
    <Field
      label={label}
      name={id(k)}
      hint={hint ?? "https://… or a link variable such as {{ preferences_url }}"}
    >
      <input
        id={id(k)}
        value={value ?? ""}
        disabled={readOnly}
        maxLength={2000}
        onChange={(e) => onChange({ ...block, [k]: e.target.value || null } as Block)}
      />
    </Field>
  );

  return (
    <div className="stack">
      <h2>{BLOCK_LABELS[block.type]}</h2>
      {issues.map((i, n) => (
        <p key={n} className="error small" role="alert">
          {i.message}
        </p>
      ))}
      {block.type === "heading" && (
        <>
          <Field label="Text" name={id("text")}>
            <input
              id={id("text")}
              value={block.text}
              maxLength={500}
              disabled={readOnly}
              onChange={(e) => onChange({ ...block, text: e.target.value })}
            />
          </Field>
          {!readOnly && (
            <VariablePicker
              variables={variables}
              onPick={(v) => onChange({ ...block, text: block.text + v })}
            />
          )}
          <Field label="Size" name={id("level")}>
            <select
              id={id("level")}
              value={block.level}
              disabled={readOnly}
              onChange={(e) => onChange({ ...block, level: Number(e.target.value) as 1 | 2 | 3 })}
            >
              <option value={1}>Large</option>
              <option value={2}>Medium</option>
              <option value={3}>Small</option>
            </select>
          </Field>
          <ColorField
            label="Colour"
            name={id("color")}
            value={block.color ?? null}
            optional
            readOnly={readOnly}
            onChange={(c) => set("color" as never, c as never)}
          />
          {align}
        </>
      )}
      {block.type === "text" && (
        <>
          <RichText
            value={block.html}
            readOnly={readOnly}
            variables={variables}
            onChange={(html) => onChange({ ...block, html })}
          />
          {align}
        </>
      )}
      {block.type === "button" && (
        <>
          <Field label="Button text" name={id("label")}>
            <input
              id={id("label")}
              value={block.label}
              maxLength={500}
              disabled={readOnly}
              onChange={(e) => onChange({ ...block, label: e.target.value })}
            />
          </Field>
          {link("Link", block.url, "url")}
          <ColorField
            label="Button colour"
            name={id("bg")}
            value={block.background_color ?? kit.primary_color}
            readOnly={readOnly}
            onChange={(c) => onChange({ ...block, background_color: c })}
          />
          <ColorField
            label="Text colour"
            name={id("fg")}
            value={block.text_color ?? "#ffffff"}
            readOnly={readOnly}
            onChange={(c) => onChange({ ...block, text_color: c })}
          />
          <label className="row small">
            <input
              type="checkbox"
              checked={!!block.full_width}
              disabled={readOnly}
              onChange={(e) => onChange({ ...block, full_width: e.target.checked })}
            />{" "}
            Full width
          </label>
          {align}
        </>
      )}
      {block.type === "image" && (
        <>
          <ImageChooser
            brandId={brandId}
            fileId={block.file_id ?? null}
            readOnly={readOnly}
            onChange={(fileId) => onChange({ ...block, file_id: fileId, src: fileId ? null : block.src })}
          />
          <Field label="Or an image address" name={id("src")} hint="https only">
            <input
              id={id("src")}
              value={block.src ?? ""}
              disabled={readOnly || !!block.file_id}
              maxLength={2000}
              onChange={(e) => onChange({ ...block, src: e.target.value || null })}
            />
          </Field>
          <Field label="Description for screen readers (alt text)" name={id("alt")}>
            <input
              id={id("alt")}
              value={block.alt}
              maxLength={500}
              disabled={readOnly}
              onChange={(e) => onChange({ ...block, alt: e.target.value })}
            />
          </Field>
          <Field label="Width in pixels" name={id("width")} hint="Empty = full column width">
            <input
              id={id("width")}
              type="number"
              min={20}
              max={800}
              value={block.width ?? ""}
              disabled={readOnly}
              onChange={(e) => onChange({ ...block, width: e.target.value ? Number(e.target.value) : null })}
            />
          </Field>
          {link("Link (optional)", block.url, "url", "Where a click on the image goes")}
          {align}
        </>
      )}
      {block.type === "logo" && (
        <>
          <p className="small muted">
            Shows the logo from this brand&apos;s kit
            {kit.logo_file_id ? "" : " (none yet: add one under Content › Brand kits)"}.
          </p>
          <Field label="Width in pixels" name={id("width")}>
            <input
              id={id("width")}
              type="number"
              min={20}
              max={600}
              value={block.width}
              disabled={readOnly}
              onChange={(e) => onChange({ ...block, width: Number(e.target.value) || 160 })}
            />
          </Field>
          {link("Link (optional)", block.url, "url", "Usually your website")}
          {align}
        </>
      )}
      {block.type === "social" && (
        <>
          <p className="small muted">
            Shows the social links from this brand&apos;s kit as text links
            {kit.social_links.length ? "" : " (none yet: add them under Content › Brand kits)"}.
          </p>
          {align}
        </>
      )}
      {block.type === "divider" && (
        <>
          <ColorField
            label="Colour"
            name={id("color")}
            value={block.color ?? "#e5e7eb"}
            readOnly={readOnly}
            onChange={(c) => onChange({ ...block, color: c })}
          />
          <Field label="Thickness in pixels" name={id("thickness")}>
            <input
              id={id("thickness")}
              type="number"
              min={1}
              max={10}
              value={block.thickness}
              disabled={readOnly}
              onChange={(e) => onChange({ ...block, thickness: Number(e.target.value) || 1 })}
            />
          </Field>
        </>
      )}
      {block.type === "spacer" && (
        <Field label="Height in pixels" name={id("height")}>
          <input
            id={id("height")}
            type="number"
            min={4}
            max={200}
            value={block.height}
            disabled={readOnly}
            onChange={(e) => onChange({ ...block, height: Number(e.target.value) || 24 })}
          />
        </Field>
      )}
      {block.type === "html" && (
        <Field
          label="HTML"
          name={id("html")}
          hint="Scripts, forms, embedded pages and event handlers are removed when the email is rendered."
        >
          <textarea
            id={id("html")}
            className="mono"
            rows={12}
            value={block.html}
            maxLength={50000}
            disabled={readOnly}
            onChange={(e) => onChange({ ...block, html: e.target.value })}
          />
        </Field>
      )}
      {block.type === "form" && (
        <FormChooser
          brandId={brandId}
          value={block.form_id}
          readOnly={readOnly}
          onChange={(form_id) => onChange({ ...block, form_id })}
          align={align}
        />
      )}
      {block.type === "footer" && (
        <>
          <p className="small muted">
            Adds the brand&apos;s legal footer and postal address (Settings › Brands) and the unsubscribe and
            preference links. Marketing emails need one.
          </p>
          <Field label="Extra text (optional)" name={id("text")}>
            <input
              id={id("text")}
              value={block.text ?? ""}
              maxLength={500}
              disabled={readOnly}
              onChange={(e) => onChange({ ...block, text: e.target.value || null })}
            />
          </Field>
          {align}
        </>
      )}
    </div>
  );
}

/** Published forms of the page's brand; visitors fill in the chosen one on the page. */
function FormChooser({
  brandId,
  value,
  readOnly,
  onChange,
  align,
}: {
  brandId: string;
  value: string | null;
  readOnly: boolean;
  onChange: (id: string | null) => void;
  align: ReactNode;
}) {
  const [forms, setForms] = useState<Form[] | null>(null);
  useEffect(() => {
    void get<Form[]>("/forms").then(
      (all) => setForms(all.filter((f) => f.brand_id === brandId && f.status === "published")),
      () => setForms([]),
    );
  }, [brandId]);
  return (
    <>
      <Field
        label="Form"
        name="block-form"
        hint="Published forms of this page's brand. Visitors fill it in on the page."
      >
        <select
          id="block-form"
          value={value ?? ""}
          disabled={readOnly || forms === null}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">{forms === null ? "Loading…" : "Choose a form"}</option>
          {forms?.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </Field>
      {forms?.length === 0 && (
        <p className="small muted">
          This brand has no published forms yet. Create and publish one under Forms first.
        </p>
      )}
      {align}
    </>
  );
}

function SectionPanel({
  section,
  brandId,
  readOnly,
  onChange,
}: {
  section: Section;
  brandId: string;
  readOnly: boolean;
  onChange: (s: Section) => void;
}) {
  const [name, setName] = useState("");
  const save = useAction();
  const [saved, setSaved] = useState(false);
  return (
    <div className="stack">
      <h2>Section</h2>
      <Field label="Columns" name="section-columns" hint="Narrow screens show columns one below the other.">
        <select
          id="section-columns"
          value={section.columns.length}
          disabled={readOnly}
          onChange={(e) => {
            const n = Number(e.target.value);
            const columns = section.columns.slice(0, n);
            // Blocks of removed columns move to the last remaining one.
            for (const extra of section.columns.slice(n)) columns[n - 1]!.blocks.push(...extra.blocks);
            while (columns.length < n) columns.push(newSection(1).columns[0]!);
            onChange({ ...section, columns });
          }}
        >
          {[1, 2, 3, 4].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </Field>
      <ColorField
        label="Background"
        name="section-bg"
        value={section.background_color ?? null}
        optional
        readOnly={readOnly}
        onChange={(c) => onChange({ ...section, background_color: c })}
      />
      <Field label="Space above and below (pixels)" name="section-padding">
        <input
          id="section-padding"
          type="number"
          min={0}
          max={80}
          value={section.padding}
          disabled={readOnly}
          onChange={(e) =>
            onChange({ ...section, padding: Math.max(0, Math.min(80, Number(e.target.value) || 0)) })
          }
        />
      </Field>
      {!readOnly && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void save
              .run(() => post("/saved-sections", { name, brand_id: brandId, section }))
              .then((r) => {
                if (r) {
                  setSaved(true);
                  setName("");
                }
              });
          }}
        >
          <Field
            label="Save this section to reuse it"
            name="saved-name"
            error={save.error instanceof ApiError ? save.error.message : undefined}
          >
            <input
              id="saved-name"
              value={name}
              maxLength={120}
              placeholder="Name, e.g. Hero"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <button className="btn btn-sm" disabled={!name.trim() || save.pending}>
            Save section
          </button>
          {saved && <span className="small">Saved. It is listed under Saved sections.</span>}
        </form>
      )}
    </div>
  );
}

function SettingsPanel({
  target,
  settings,
  readOnly,
  onChange,
}: {
  target: ContentTarget;
  settings: EmailDocument["settings"];
  readOnly: boolean;
  onChange: (s: EmailDocument["settings"]) => void;
}) {
  const max = target === "email" ? 800 : 1200;
  const fallback = target === "email" ? 600 : 960;
  return (
    <div className="stack">
      <h2>{target === "email" ? "Email settings" : "Page settings"}</h2>
      <Field
        label={target === "email" ? "Width in pixels" : "Content width in pixels"}
        name="settings-width"
        hint={
          target === "email" ? "480 to 800; 600 suits most inboxes." : "480 to 1200; 960 suits most pages."
        }
      >
        <input
          id="settings-width"
          type="number"
          min={480}
          max={max}
          value={settings.width}
          disabled={readOnly}
          onChange={(e) =>
            onChange({
              ...settings,
              width: Math.max(480, Math.min(max, Number(e.target.value) || fallback)),
            })
          }
        />
      </Field>
      <Field label="Font" name="settings-font">
        <select
          id="settings-font"
          value={settings.font}
          disabled={readOnly}
          onChange={(e) => onChange({ ...settings, font: e.target.value as FontKey })}
        >
          {(Object.keys(FONT_LABELS) as FontKey[]).map((f) => (
            <option key={f} value={f}>
              {FONT_LABELS[f]}
            </option>
          ))}
        </select>
      </Field>
      <ColorField
        label="Page background"
        name="settings-bg"
        value={settings.background_color}
        readOnly={readOnly}
        onChange={(c) => onChange({ ...settings, background_color: c! })}
      />
      <ColorField
        label="Content background"
        name="settings-content-bg"
        value={settings.content_background_color}
        readOnly={readOnly}
        onChange={(c) => onChange({ ...settings, content_background_color: c! })}
      />
      <ColorField
        label="Text"
        name="settings-text"
        value={settings.text_color}
        readOnly={readOnly}
        onChange={(c) => onChange({ ...settings, text_color: c! })}
      />
      <ColorField
        label="Links"
        name="settings-link"
        value={settings.link_color}
        readOnly={readOnly}
        onChange={(c) => onChange({ ...settings, link_color: c! })}
      />
    </div>
  );
}

// ------------------------------------------------------------------ inputs

export function ColorField({
  label,
  name,
  value,
  optional,
  readOnly,
  onChange,
}: {
  label: string;
  name: string;
  value: string | null;
  optional?: boolean;
  readOnly: boolean;
  onChange: (c: string | null) => void;
}) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const valid = /^#[0-9a-fA-F]{6}$/.test(text);
  return (
    <Field label={label} name={name} error={text && !valid ? "Use a colour like #1a2b3c" : undefined}>
      <div className="row">
        <input
          type="color"
          aria-label={`${label} picker`}
          value={valid ? text : "#000000"}
          disabled={readOnly}
          onChange={(e) => {
            setText(e.target.value);
            onChange(e.target.value);
          }}
        />
        <input
          id={name}
          value={text}
          maxLength={7}
          disabled={readOnly}
          placeholder={optional ? "Default" : "#000000"}
          onChange={(e) => {
            setText(e.target.value);
            if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) onChange(e.target.value);
            else if (!e.target.value && optional) onChange(null);
          }}
        />
      </div>
    </Field>
  );
}

function VariablePicker({
  variables,
  onPick,
  label = "Insert variable",
}: {
  variables: { path: string; label: string }[];
  onPick: (v: string) => void;
  label?: string;
}) {
  return (
    <select
      aria-label={label}
      value=""
      onChange={(e) => {
        if (e.target.value) onPick(`{{ ${e.target.value} }}`);
      }}
    >
      <option value="">Insert variable…</option>
      {variables.map((v) => (
        <option key={v.path} value={v.path}>
          {v.label}
        </option>
      ))}
    </select>
  );
}

// Same allow-list as the server's text blocks; the server sanitises again when rendering.
const TEXT_TAGS = ["p", "br", "strong", "b", "em", "i", "u", "a", "ul", "ol", "li"];
const cleanText = (html: string) =>
  DOMPurify.sanitize(html, { ALLOWED_TAGS: TEXT_TAGS, ALLOWED_ATTR: ["href", "title"] });

/** A small rich-text editor for text blocks: bold, italic, underline, links and lists. */
function RichText({
  value,
  readOnly,
  variables,
  onChange,
}: {
  value: string;
  readOnly: boolean;
  variables: { path: string; label: string }[];
  onChange: (html: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Set once per block: rewriting the content while typing would move the caret.
    if (ref.current) ref.current.innerHTML = cleanText(value);
  }, []);
  const emit = () => ref.current && onChange(cleanText(ref.current.innerHTML));
  const command = (name: string, arg?: string) => {
    ref.current?.focus();
    document.execCommand(name, false, arg);
    emit();
  };
  return (
    <div className="field">
      <span id="rich-text-label" className="label">
        Text
      </span>
      {!readOnly && (
        <div className="row rich-toolbar" role="toolbar" aria-label="Formatting">
          <button type="button" className="btn btn-sm" onClick={() => command("bold")} aria-label="Bold">
            <b>B</b>
          </button>
          <button type="button" className="btn btn-sm" onClick={() => command("italic")} aria-label="Italic">
            <i>I</i>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => command("underline")}
            aria-label="Underline"
          >
            <u>U</u>
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              const url = window.prompt("Link address (https://…)");
              if (url) command("createLink", url);
            }}
          >
            Link
          </button>
          <button type="button" className="btn btn-sm" onClick={() => command("insertUnorderedList")}>
            • List
          </button>
          <button type="button" className="btn btn-sm" onClick={() => command("insertOrderedList")}>
            1. List
          </button>
          <VariablePicker variables={variables} onPick={(v) => command("insertText", v)} />
        </div>
      )}
      <div
        ref={ref}
        className="rich-text"
        contentEditable={!readOnly}
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-labelledby="rich-text-label"
        onInput={emit}
        onBlur={emit}
      />
    </div>
  );
}

function ImageChooser({
  brandId,
  fileId,
  readOnly,
  onChange,
}: {
  brandId: string;
  fileId: string | null;
  readOnly: boolean;
  onChange: (fileId: string | null) => void;
}) {
  const upload = useAction();
  const [browsing, setBrowsing] = useState(false);
  const library = useLoad(
    async () =>
      browsing
        ? (await get<Asset[]>("/assets?kind=image&limit=48")).filter(
            (a) => a.brand_id === null || a.brand_id === brandId,
          )
        : null,
    [browsing, brandId],
  );
  return (
    <div className="field">
      <span className="label">Image</span>
      {fileId && (
        <img src={`/api/v1/files/${fileId}/content`} alt="" style={{ maxWidth: "100%", maxHeight: 120 }} />
      )}
      {!readOnly && (
        <div className="row">
          <label className="btn btn-sm">
            {fileId ? "Replace image" : "Upload image"}
            <input
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file)
                  void upload.run(() => uploadFile(file, "asset", brandId)).then((id) => id && onChange(id));
              }}
            />
          </label>
          <button type="button" className="btn btn-sm" onClick={() => setBrowsing(!browsing)}>
            {browsing ? "Close library" : "Choose from library"}
          </button>
          {fileId && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(null)}>
              Remove
            </button>
          )}
        </div>
      )}
      {browsing && (
        <div className="asset-picker" role="list" aria-label="Image library">
          {library.data?.length === 0 && <span className="small muted">No images in the library yet.</span>}
          {library.data?.map((a) => (
            <button
              key={a.id}
              type="button"
              role="listitem"
              className="asset-pick"
              aria-label={`Use ${a.name}`}
              onClick={() => {
                onChange(a.id);
                setBrowsing(false);
              }}
            >
              <img src={`/api/v1/files/${a.id}/content`} alt="" />
            </button>
          ))}
        </div>
      )}
      {upload.pending && <span className="small">Uploading…</span>}
      <ErrorAlert error={upload.error} />
    </div>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

// ------------------------------------------------------------------ issues, saved sections, preview

function IssueList({ issues, onGo }: { issues: ContentIssue[]; onGo: (path: string) => void }) {
  if (issues.length === 0) return null;
  return (
    <div className="alert alert-warning" role="status">
      <strong>
        {issues.length === 1 ? "1 thing needs attention" : `${issues.length} things need attention`} before
        this email can be sent:
      </strong>
      <ul className="issue-list">
        {issues.map((i, n) => (
          <li key={n}>
            {i.path.startsWith("document.") ? (
              <button className="link-button" onClick={() => onGo(i.path)}>
                {i.message}
              </button>
            ) : (
              <span>
                {i.path === "subject" ? "Subject: " : i.path === "preheader" ? "Preview text: " : ""}
                {i.message}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SavedSections({ brandId, onInsert }: { brandId: string; onInsert: (s: Section) => void }) {
  const [items, setItems] = useState<SavedSection[] | null>(null);
  useEffect(() => {
    void get<SavedSection[]>(`/saved-sections?brand_id=${brandId}`).then(setItems, () => setItems([]));
  }, [brandId]);
  if (!items?.length) return null;
  return (
    <>
      <h2>Saved sections</h2>
      <div className="palette-items">
        {items.map((s) => (
          <button key={s.id} className="btn btn-sm" onClick={() => onInsert(s.section)}>
            {s.name}
          </button>
        ))}
      </div>
    </>
  );
}

function useCustomFields() {
  const [fields, setFields] = useState<CustomField[]>([]);
  useEffect(() => {
    void get<CustomField[]>("/custom-fields").then(
      (f) => setFields(f.filter((x) => !x.archived_at)),
      () => setFields([]),
    );
  }, []);
  return fields;
}

function PreviewPanel({ value, brandId }: { value: EditorValue; brandId: string }) {
  const [width, setWidth] = useState<"desktop" | "mobile">("desktop");
  const [view, setView] = useState<"html" | "text">("html");
  const [email, setEmail] = useState("");
  const [contact, setContact] = useState<{ id: string; label: string } | null>(null);
  const [result, setResult] = useState<EmailPreview | null>(null);
  const render = useAction();
  const find = useAction();

  async function refresh(contactId = contact?.id) {
    const r = await render.run(() =>
      post<EmailPreview>("/email-preview", {
        brand_id: brandId,
        subject: value.subject,
        preheader: value.preheader,
        document: value.document,
        ...(contactId ? { contact_id: contactId } : {}),
      }),
    );
    if (r) setResult(r);
  }

  useEffect(() => {
    void refresh();
    // Rendered when the tab opens; Refresh renders again.
  }, []);

  return (
    <div className="preview-panel">
      <div className="row preview-controls">
        <div className="row" role="group" aria-label="Screen size">
          <button
            className="btn btn-sm"
            aria-pressed={width === "desktop"}
            onClick={() => setWidth("desktop")}
          >
            Desktop
          </button>
          <button className="btn btn-sm" aria-pressed={width === "mobile"} onClick={() => setWidth("mobile")}>
            Mobile
          </button>
        </div>
        <div className="row" role="group" aria-label="Format">
          <button className="btn btn-sm" aria-pressed={view === "html"} onClick={() => setView("html")}>
            HTML
          </button>
          <button className="btn btn-sm" aria-pressed={view === "text"} onClick={() => setView("text")}>
            Plain text
          </button>
        </div>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            void find
              .run(() =>
                get<{ id: string; email: string | null; name: string | null }[]>(
                  `/contacts?q=${encodeURIComponent(email)}&limit=1`,
                ),
              )
              .then((list) => {
                const c = list?.[0];
                if (c) {
                  setContact({ id: c.id, label: c.name || c.email || c.id });
                  void refresh(c.id);
                } else if (list) find.setError(new ApiError(404, "not_found", "No contact found"));
              });
          }}
        >
          <label className="sr-only" htmlFor="preview-contact">
            Preview as contact
          </label>
          <input
            id="preview-contact"
            placeholder="Preview as contact (email)"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button className="btn btn-sm" disabled={!email.trim() || find.pending}>
            Use contact
          </button>
        </form>
        <button className="btn btn-sm btn-primary" onClick={() => void refresh()} disabled={render.pending}>
          Refresh preview
        </button>
      </div>
      <p className="small muted">
        {contact ? (
          <>
            Showing {contact.label}&apos;s details.{" "}
            <button
              className="link-button"
              onClick={() => {
                setContact(null);
                void refresh(undefined);
              }}
            >
              Use sample values
            </button>
          </>
        ) : (
          "Showing sample values. Links to unsubscribe and preferences are examples."
        )}
      </p>
      <ErrorAlert error={render.error ?? find.error} />
      {result && (
        <>
          {result.subject !== null && (
            <p>
              <strong>Subject:</strong> <span data-testid="preview-subject">{result.subject}</span>
            </p>
          )}
          {result.html === null ? (
            <div className="alert alert-warning" role="status">
              The email cannot be shown until these are fixed: {result.issues.map((i) => i.message).join(" ")}
            </div>
          ) : view === "html" ? (
            <iframe
              title="Email preview"
              className="preview-frame"
              // No scripts, forms or navigation: the preview only displays the email.
              sandbox=""
              srcDoc={result.html}
              style={{ width: width === "mobile" ? 375 : "100%" }}
            />
          ) : (
            <pre className="code-block preview-text">{result.text}</pre>
          )}
        </>
      )}
      {!result && render.pending && <p className="small">Rendering…</p>}
      {result && result.issues.length > 0 && result.html !== null && (
        <p className="small">
          <Badge kind="warning">{result.issues.length} to fix</Badge> The preview shows the email as it is
          now.
        </p>
      )}
    </div>
  );
}
