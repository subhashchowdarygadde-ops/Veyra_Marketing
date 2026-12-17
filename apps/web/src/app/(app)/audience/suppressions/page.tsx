"use client";

import { useState, type FormEvent } from "react";
import { CHANNEL_LABELS } from "@/components/audience";
import { DateTime, EmptyState, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import { ApiError, api, del, post, type Channel, type Suppression } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const REASONS: Record<string, string> = {
  manual: "Added by hand",
  legal: "Legal request",
  imported: "Imported list",
  hard_bounce: "Hard bounce",
  complaint: "Spam complaint",
  unsubscribe_all: "Unsubscribed from all",
};

export default function SuppressionsPage() {
  const { permissions } = useSession();
  const canManage = permissions.has("compliance.manage");
  const [channel, setChannel] = useState<"" | Channel>("");
  const [extra, setExtra] = useState<Suppression[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const first = useLoad(async () => {
    const res = await api<Suppression[]>(
      "GET",
      `/suppressions?limit=50${channel ? `&channel=${channel}` : ""}`,
    );
    setExtra([]);
    setCursor((res.meta.next_cursor as string | null) ?? null);
    return res.data;
  }, [channel]);
  const action = useAction();
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  const [form, setForm] = useState({
    channel: "email" as Channel,
    identifier: "",
    reason: "manual",
    note: "",
  });
  const [check, setCheck] = useState<string | null>(null);

  async function more() {
    if (!cursor) return;
    const res = await api<Suppression[]>(
      "GET",
      `/suppressions?limit=50&cursor=${cursor}${channel ? `&channel=${channel}` : ""}`,
    );
    setExtra((x) => [...x, ...res.data]);
    setCursor((res.meta.next_cursor as string | null) ?? null);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (await action.run(() => post("/suppressions", { ...form, note: form.note || null }))) {
      setForm({ ...form, identifier: "", note: "" });
      await first.reload();
    }
  }

  async function lookup() {
    const res = await action.run(() =>
      post<{ suppressed: boolean }>("/suppressions/check", {
        channel: form.channel,
        identifier: form.identifier,
      }),
    );
    if (res) setCheck(res.suppressed ? "This address is suppressed." : "This address is not suppressed.");
  }

  async function remove(s: Suppression) {
    const warn =
      s.reason === "hard_bounce" || s.reason === "complaint"
        ? " Messages to it may bounce or be reported as spam again."
        : "";
    if (!window.confirm(`Remove this suppression?${warn}`)) return;
    if (await action.run(() => del(`/suppressions/${s.id}`))) await first.reload();
  }

  const rows = [...(first.data ?? []), ...extra];
  return (
    <>
      <PageHeader
        title="Suppressions"
        description="Addresses that never receive messages on a channel, whatever their consent says. Only a masked hint is shown; the list keeps working after a contact is deleted."
      />
      <ErrorAlert error={first.error ?? action.error} />
      {check && <Notice kind="info">{check}</Notice>}
      <form
        className="section"
        onSubmit={canManage ? add : (e) => (e.preventDefault(), void lookup())}
        aria-label="Suppress an address"
      >
        <div className="grid-2">
          <Field label="Channel" name="s-channel">
            <select
              id="s-channel"
              value={form.channel}
              onChange={(e) => setForm({ ...form, channel: e.target.value as Channel })}
            >
              {(Object.keys(CHANNEL_LABELS) as Channel[]).map((c) => (
                <option key={c} value={c}>
                  {CHANNEL_LABELS[c]}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label={form.channel === "email" ? "Email address" : "Phone number"}
            name="s-identifier"
            error={fields.identifier}
          >
            <input
              id="s-identifier"
              required
              maxLength={254}
              value={form.identifier}
              onChange={(e) => setForm({ ...form, identifier: e.target.value })}
            />
          </Field>
          {canManage && (
            <>
              <Field label="Reason" name="s-reason">
                <select
                  id="s-reason"
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                >
                  <option value="manual">Added by hand</option>
                  <option value="legal">Legal request</option>
                  <option value="imported">Imported list</option>
                </select>
              </Field>
              <Field label="Note" name="s-note">
                <input
                  id="s-note"
                  maxLength={500}
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                />
              </Field>
            </>
          )}
        </div>
        <div className="row">
          {canManage && (
            <button
              className="btn btn-primary"
              type="submit"
              disabled={action.pending || !form.identifier.trim()}
            >
              Suppress
            </button>
          )}
          <button
            className="btn"
            type="button"
            disabled={action.pending || !form.identifier.trim()}
            onClick={() => void lookup()}
          >
            Check address
          </button>
        </div>
      </form>
      <div className="section">
        <label className="row small" style={{ marginBottom: 12 }}>
          Channel{" "}
          <select
            aria-label="Filter by channel"
            value={channel}
            onChange={(e) => setChannel(e.target.value as "" | Channel)}
          >
            <option value="">All</option>
            {(Object.keys(CHANNEL_LABELS) as Channel[]).map((c) => (
              <option key={c} value={c}>
                {CHANNEL_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        {rows.length === 0 ? (
          <EmptyState title="Nothing suppressed">
            Bounces and complaints are added automatically once sending starts.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Address</th>
                <th>Channel</th>
                <th>Reason</th>
                <th>Added</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  <td className="mono">{s.identifier_hint ?? "erased"}</td>
                  <td>{CHANNEL_LABELS[s.channel]}</td>
                  <td>
                    {REASONS[s.reason] ?? s.reason}
                    {s.note && <div className="small muted">{s.note}</div>}
                  </td>
                  <td>
                    <DateTime value={s.created_at} />
                  </td>
                  <td>
                    <DateTime value={s.expires_at} />
                  </td>
                  <td className="actions">
                    {canManage && (
                      <button className="btn btn-sm btn-ghost" onClick={() => void remove(s)}>
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {cursor && (
          <button className="btn" style={{ marginTop: 12 }} onClick={() => void more()}>
            Load more
          </button>
        )}
      </div>
    </>
  );
}
