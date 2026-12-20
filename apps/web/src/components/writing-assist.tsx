"use client";

import { useState } from "react";
import { ErrorAlert } from "@/components/ui";
import { get, post } from "@/lib/api";
import { useAction, useLoad } from "@/lib/use-async";

export type AssistTask = "rewrite" | "shorten" | "subject_lines" | "sms" | "social";
const LABELS: Record<AssistTask, string> = {
  rewrite: "Rewrite",
  shorten: "Make it shorter",
  subject_lines: "Subject lines",
  sms: "Fit in one SMS",
  social: "Social post",
};
const TONES = ["friendly", "professional", "playful", "urgent"] as const;

let statusCache: Promise<{ available: boolean }> | null = null;

/**
 * Writing assist (AI-01): suggestions for the text being written, from the AI provider the
 * installation has switched on. Shows nothing when none is: no button that does nothing.
 * A suggestion is used only when the person chooses it.
 */
export function WritingAssist({
  brandId,
  text,
  tasks,
  onUse,
}: {
  brandId: string;
  text: string;
  tasks: AssistTask[];
  onUse: (text: string) => void;
}) {
  const status = useLoad(() => (statusCache ??= get<{ available: boolean }>("/assist/status")));
  const [task, setTask] = useState<AssistTask>(tasks[0]!);
  const [tone, setTone] = useState("");
  const [result, setResult] = useState<{ suggestions: string[]; message?: string } | null>(null);
  const action = useAction();
  if (!status.data?.available) return null;

  return (
    <div className="assist" role="group" aria-label="Writing assist">
      <div className="row small">
        <span className="muted">Suggestions by AI</span>
        <select aria-label="Assist task" value={task} onChange={(e) => setTask(e.target.value as AssistTask)}>
          {tasks.map((t) => (
            <option key={t} value={t}>
              {LABELS[t]}
            </option>
          ))}
        </select>
        <select aria-label="Tone" value={tone} onChange={(e) => setTone(e.target.value)}>
          <option value="">Any tone</option>
          {TONES.map((t) => (
            <option key={t} value={t}>
              {t[0]!.toUpperCase() + t.slice(1)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-sm"
          disabled={action.pending || !text.trim()}
          onClick={() =>
            void action
              .run(() =>
                post<{ suggestions: string[]; message?: string }>("/assist/suggestions", {
                  task,
                  text,
                  brand_id: brandId,
                  ...(tone ? { tone } : {}),
                }),
              )
              .then((r) => r && setResult(r))
          }
        >
          {action.pending ? "Thinking…" : "Suggest"}
        </button>
      </div>
      <ErrorAlert error={action.error} />
      {result?.message && <p className="small muted">{result.message}</p>}
      {result && result.suggestions.length > 0 && (
        <ul className="assist-list">
          {result.suggestions.map((s, i) => (
            <li key={i}>
              <span>{s}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  onUse(s);
                  setResult(null);
                }}
              >
                Use this
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="small muted">Review suggestions before you use them: AI can make mistakes.</p>
    </div>
  );
}
