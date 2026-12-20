"use client";

import { useState } from "react";
import type { JourneyDefinition, JourneyIssue, JourneyNode, JourneyStats } from "@/lib/api";
import { describeCondition, durationText, layout, outlets, stepLabel } from "@/lib/journey-model";

const W = 220;
const H = 96;
const GX = 48;
const GY = 72;
const TOP = 90;

/** What a step does, in a few words, for its box on the canvas. */
export function summary(n: JourneyNode, names: (kind: string, id: string) => string): string {
  switch (n.type) {
    case "send_email":
      return names("template", n.template_id);
    case "add_tag":
    case "remove_tag":
      return names("tag", n.tag_id);
    case "add_to_list":
    case "remove_from_list":
      return names("list", n.list_id);
    case "set_lifecycle_stage":
      return n.stage;
    case "update_field":
      return `${n.field} → ${n.value || "empty"}`;
    case "notify":
      return `Email ${n.member_ids.map((m) => names("member", m)).join(", ")}`;
    case "wait":
      return durationText(n.duration);
    case "wait_until":
      return `${n.time}${n.days.length ? ` on ${n.days.join(", ")}` : ""}`;
    case "wait_for_event":
      return `${n.event.type === "custom_event" ? n.event.event : n.event.type.replace("_", " ")}, at most ${durationText(n.timeout)}`;
    case "condition":
      return describeCondition(n.condition, names);
    case "split":
      return `${n.branches.length} branch${n.branches.length === 1 ? "" : "es"} and everyone else`;
    case "exit":
      return "Leave the journey";
  }
}

/**
 * The journey as a diagram: the trigger on top, then each step in rows so every link goes down,
 * labelled where a step has more than one path. Steps are buttons (Tab moves through them in
 * order); zoom with the buttons and scroll to move around.
 */
export function JourneyCanvas({
  def,
  trigger,
  selected,
  onSelect,
  issues,
  names,
  stats,
}: {
  def: JourneyDefinition;
  trigger: string;
  selected: string | null;
  onSelect: (id: string) => void;
  issues: JourneyIssue[];
  names: (kind: string, id: string) => string;
  /** Counts of the published journey, shown on each step. */
  stats?: JourneyStats["nodes"] | null;
}) {
  const [zoom, setZoom] = useState(1);
  const { placed, rows, columns } = layout(def);
  const perRow = new Map<number, number>();
  for (const p of placed) perRow.set(p.rank, (perRow.get(p.rank) ?? 0) + 1);
  const width = Math.max(1, columns) * (W + GX);
  const pos = new Map<string, { x: number; y: number }>();
  for (const p of placed) {
    const offset = ((columns - (perRow.get(p.rank) ?? 1)) * (W + GX)) / 2;
    pos.set(p.node.id, { x: offset + p.column * (W + GX) + GX / 2, y: TOP + p.rank * (H + GY) });
  }
  const height = TOP + rows * (H + GY) + 40;
  const issueCount = (id: string) => issues.filter((i) => i.node_id === id).length;
  const triggerX = width / 2 - W / 2;
  const start = def.start ? pos.get(def.start) : undefined;

  const edges: { d: string; label: string | null; lx: number; ly: number; end: boolean }[] = [];
  for (const p of placed) {
    const from = pos.get(p.node.id)!;
    const outs = outlets(p.node);
    outs.forEach((o, i) => {
      const sx = from.x + (W * (i + 1)) / (outs.length + 1);
      const sy = from.y + H;
      const to = o.target ? pos.get(o.target) : undefined;
      if (to) {
        const tx = to.x + W / 2;
        const ty = to.y;
        const mid = (sy + ty) / 2;
        edges.push({
          d: `M ${sx} ${sy} C ${sx} ${mid}, ${tx} ${mid}, ${tx} ${ty}`,
          label: o.label,
          lx: (sx + tx) / 2,
          ly: sy + 18,
          end: false,
        });
      } else
        edges.push({
          d: `M ${sx} ${sy} L ${sx} ${sy + 26}`,
          label: o.label ? `${o.label}: end` : "End",
          lx: sx,
          ly: sy + 40,
          end: true,
        });
    });
  }

  return (
    <div className="journey-canvas-wrap">
      <div className="row journey-zoom" role="group" aria-label="Zoom">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setZoom((z) => Math.max(0.4, z - 0.2))}
          aria-label="Zoom out"
        >
          −
        </button>
        <span className="small" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setZoom((z) => Math.min(1.6, z + 0.2))}
          aria-label="Zoom in"
        >
          +
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setZoom(1)}>
          Reset
        </button>
      </div>
      <div className="journey-canvas" data-testid="journey-canvas">
        <div style={{ width: width * zoom, height: height * zoom }}>
          <div
            style={{
              width,
              height,
              transform: `scale(${zoom})`,
              transformOrigin: "0 0",
              position: "relative",
            }}
          >
            <svg width={width} height={height} className="journey-edges" aria-hidden="true">
              {start && (
                <path
                  d={`M ${width / 2} ${10 + 52} C ${width / 2} ${TOP - 10}, ${start.x + W / 2} ${TOP - 30}, ${start.x + W / 2} ${start.y}`}
                />
              )}
              {edges.map((e, i) => (
                <g key={i}>
                  <path d={e.d} className={e.end ? "end" : undefined} />
                  {e.label && (
                    <text x={e.lx} y={e.ly} textAnchor="middle">
                      {e.label}
                    </text>
                  )}
                </g>
              ))}
            </svg>
            <div className="journey-trigger" style={{ left: triggerX, top: 10, width: W }}>
              <span className="small muted">Starts when</span>
              <strong>{trigger}</strong>
            </div>
            {placed.map((p) => {
              const at = pos.get(p.node.id)!;
              const n = issueCount(p.node.id);
              return (
                <button
                  key={p.node.id}
                  type="button"
                  className={`journey-node${selected === p.node.id ? " selected" : ""}${p.reachable ? "" : " loose"}${n ? " has-issues" : ""}`}
                  style={{ left: at.x, top: at.y, width: W, height: H }}
                  onClick={() => onSelect(p.node.id)}
                  aria-pressed={selected === p.node.id}
                  data-testid={`node-${p.node.id}`}
                >
                  <span className="journey-node-type">{stepLabel(p.node.type)}</span>
                  <strong>{p.node.label || summary(p.node, names)}</strong>
                  {p.node.label && <span className="small muted">{summary(p.node, names)}</span>}
                  {n > 0 && (
                    <span className="badge badge-warning journey-node-issues">
                      {n} issue{n === 1 ? "" : "s"}
                    </span>
                  )}
                  {!p.reachable && <span className="small">Not connected</span>}
                  {stats?.[p.node.id] && (
                    <span className="journey-node-stats" data-testid={`stats-${p.node.id}`}>
                      {stats[p.node.id]!.now} here · {stats[p.node.id]!.passed} through
                      {stats[p.node.id]!.skipped ? ` · ${stats[p.node.id]!.skipped} skipped` : ""}
                      {stats[p.node.id]!.failed ? ` · ${stats[p.node.id]!.failed} failed` : ""}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
