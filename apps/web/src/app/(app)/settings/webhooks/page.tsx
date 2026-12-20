"use client";

import { useState, type FormEvent } from "react";
import { Badge, DateTime, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import { ApiError, del, get, patch, post, type WebhookDelivery, type WebhookEndpoint } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const STATUS: Record<WebhookDelivery["status"], { label: string; kind?: "success" | "danger" | "warning" }> =
  {
    pending: { label: "Waiting" },
    retrying: { label: "Retrying", kind: "warning" },
    succeeded: { label: "Delivered", kind: "success" },
    failed: { label: "Failed", kind: "danger" },
  };

/** Outbound webhooks (INT-03): endpoints, their signing secret, the delivery log, test and replay. */
export default function WebhooksPage() {
  const { permissions, allBrands, organization } = useSession();
  const allowed = permissions.has("developers.manage") && allBrands;
  const tz = organization.time_zone;
  const data = useLoad(async () => {
    if (!allowed) return null;
    const [endpoints, types] = await Promise.all([
      get<WebhookEndpoint[]>("/webhook-endpoints"),
      get<string[]>("/webhook-event-types"),
    ]);
    return { endpoints, types };
  }, [allowed]);
  const action = useAction();
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [all, setAll] = useState(true);
  const [types, setTypes] = useState<string[]>([]);
  const [secret, setSecret] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};

  async function create(e: FormEvent) {
    e.preventDefault();
    const created = await action.run(() =>
      post<WebhookEndpoint>("/webhook-endpoints", {
        url,
        description: description || null,
        event_types: all ? ["*"] : types,
      }),
    );
    if (created?.secret) {
      setSecret(created.secret);
      setUrl("");
      setDescription("");
      setTypes([]);
      setAll(true);
      await data.reload();
    }
  }

  async function run(fn: () => Promise<unknown>) {
    await action.run(fn);
    await data.reload();
  }

  if (!allowed)
    return (
      <>
        <PageHeader title="Webhooks" />
        <Notice kind="info">
          Webhooks carry events from every brand, so only members with the “Manage API keys and webhooks”
          permission and access to all brands can see them.
        </Notice>
      </>
    );

  return (
    <>
      <PageHeader
        title="Webhooks"
        description="Send events (new contacts, form submissions, clicks, unsubscribes…) to your own systems as they happen. Each request is signed; failed deliveries are retried for 72 hours."
      />
      <ErrorAlert error={data.error ?? action.error} />
      {secret && (
        <div className="section">
          <Notice kind="warning">
            Copy this signing secret now. You won&apos;t be able to see it again. Check each request&apos;s
            Veyra-Signature header with it.
          </Notice>
          <div className="code-block mono" data-testid="webhook-secret">
            {secret}
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-sm" onClick={() => void navigator.clipboard.writeText(secret)}>
              Copy
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => setSecret(null)}>
              Done
            </button>
          </div>
        </div>
      )}

      {data.data && (
        <form className="section" onSubmit={create} noValidate aria-label="Add endpoint">
          <h2>Add an endpoint</h2>
          <div className="grid-2">
            <Field
              label="Endpoint address"
              name="wh-url"
              error={fields.url}
              hint="An https:// address you control."
            >
              <input
                id="wh-url"
                type="url"
                required
                value={url}
                placeholder="https://example.com/webhooks/veyra"
                onChange={(e) => setUrl(e.target.value)}
              />
            </Field>
            <Field label="Description (optional)" name="wh-description" error={fields.description}>
              <input
                id="wh-description"
                value={description}
                maxLength={200}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
          </div>
          <fieldset className="fieldset">
            <legend>Events</legend>
            <label className="row">
              <input type="radio" name="wh-all" checked={all} onChange={() => setAll(true)} /> All events,
              including ones added later
            </label>
            <label className="row">
              <input type="radio" name="wh-all" checked={!all} onChange={() => setAll(false)} /> Only the
              events I choose
            </label>
            {!all && (
              <div className="checks">
                {data.data.types.map((t) => (
                  <label key={t} className="mono small">
                    <input
                      type="checkbox"
                      checked={types.includes(t)}
                      onChange={(e) =>
                        setTypes(e.target.checked ? [...types, t] : types.filter((x) => x !== t))
                      }
                    />
                    {t}
                  </label>
                ))}
              </div>
            )}
            {fields.event_types && <span className="error small">{fields.event_types}</span>}
          </fieldset>
          <button
            className="btn btn-primary"
            type="submit"
            disabled={action.pending || !url || (!all && types.length === 0)}
          >
            Add endpoint
          </button>
        </form>
      )}

      <div className="section">
        <table className="table">
          <thead>
            <tr>
              <th>Endpoint</th>
              <th>Events</th>
              <th>Secret</th>
              <th>Health</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.data?.endpoints.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No webhook endpoints yet.
                </td>
              </tr>
            )}
            {data.data?.endpoints.map((ep) => (
              <EndpointRow
                key={ep.id}
                ep={ep}
                tz={tz}
                open={open === ep.id}
                onToggle={() => setOpen(open === ep.id ? null : ep.id)}
                pending={action.pending}
                onTest={() => run(() => post(`/webhook-endpoints/${ep.id}/test`))}
                onRotate={async () => {
                  const r = await action.run(() =>
                    post<WebhookEndpoint>(`/webhook-endpoints/${ep.id}/rotate-secret`),
                  );
                  if (r?.secret) setSecret(r.secret);
                  await data.reload();
                }}
                onStatus={(status) => run(() => patch(`/webhook-endpoints/${ep.id}`, { status }))}
                onDelete={() => run(() => del(`/webhook-endpoints/${ep.id}`))}
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function EndpointRow({
  ep,
  tz,
  open,
  onToggle,
  pending,
  onTest,
  onRotate,
  onStatus,
  onDelete,
}: {
  ep: WebhookEndpoint;
  tz: string;
  open: boolean;
  onToggle: () => void;
  pending: boolean;
  onTest: () => Promise<void>;
  onRotate: () => Promise<void>;
  onStatus: (s: "active" | "disabled") => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <>
      <tr>
        <td>
          <div className="mono small" style={{ wordBreak: "break-all" }}>
            {ep.url}
          </div>
          {ep.description && <div className="small muted">{ep.description}</div>}
        </td>
        <td className="small">{ep.event_types.includes("*") ? "All events" : ep.event_types.join(", ")}</td>
        <td className="mono small">…{ep.secret_hint}</td>
        <td>
          {ep.status === "disabled" ? (
            <Badge>Disabled</Badge>
          ) : ep.consecutive_failures > 0 ? (
            <Badge kind="danger">{ep.consecutive_failures} failed in a row</Badge>
          ) : ep.last_success_at ? (
            <Badge kind="success">Working</Badge>
          ) : (
            <Badge>No deliveries yet</Badge>
          )}
          {ep.last_success_at && (
            <div className="small muted">
              Last delivered <DateTime value={ep.last_success_at} timeZone={tz} />
            </div>
          )}
        </td>
        <td className="actions">
          <button className="btn btn-sm" disabled={pending} onClick={() => void onTest()}>
            Send test
          </button>
          <button className="btn btn-sm btn-ghost" onClick={onToggle} aria-expanded={open}>
            {open ? "Hide deliveries" : "Deliveries"}
          </button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5}>
            <div className="row" style={{ flexWrap: "wrap" }}>
              <button className="btn btn-sm" disabled={pending} onClick={() => void onRotate()}>
                New signing secret
              </button>
              {ep.status === "active" ? (
                <button className="btn btn-sm" disabled={pending} onClick={() => void onStatus("disabled")}>
                  Disable
                </button>
              ) : (
                <button className="btn btn-sm" disabled={pending} onClick={() => void onStatus("active")}>
                  Enable
                </button>
              )}
              {confirmDelete ? (
                <>
                  <span className="small">Delete this endpoint and its delivery log?</span>
                  <button
                    className="btn btn-sm btn-danger"
                    disabled={pending}
                    onClick={() => void onDelete()}
                  >
                    Delete
                  </button>
                  <button className="btn btn-sm btn-ghost" onClick={() => setConfirmDelete(false)}>
                    Keep
                  </button>
                </>
              ) : (
                <button className="btn btn-sm btn-ghost" onClick={() => setConfirmDelete(true)}>
                  Delete endpoint
                </button>
              )}
            </div>
            <DeliveryLog endpointId={ep.id} tz={tz} />
          </td>
        </tr>
      )}
    </>
  );
}

function DeliveryLog({ endpointId, tz }: { endpointId: string; tz: string }) {
  const log = useLoad(
    () => get<WebhookDelivery[]>(`/webhook-endpoints/${endpointId}/deliveries?limit=50`),
    [endpointId],
  );
  const replay = useAction();
  if (log.error) return <ErrorAlert error={log.error} />;
  if (!log.data) return <p className="small">Loading…</p>;
  if (log.data.length === 0) return <p className="small muted">No deliveries yet.</p>;
  return (
    <>
      <ErrorAlert error={replay.error} />
      <table className="table" aria-label="Deliveries">
        <thead>
          <tr>
            <th>Event</th>
            <th>Status</th>
            <th>Attempts</th>
            <th>Answer</th>
            <th>When</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {log.data.map((d) => (
            <tr key={d.id}>
              <td className="mono small">{d.event_type}</td>
              <td>
                <Badge kind={STATUS[d.status].kind}>{STATUS[d.status].label}</Badge>
                {d.status === "retrying" && d.next_attempt_at && (
                  <div className="small muted">
                    Next try <DateTime value={d.next_attempt_at} timeZone={tz} />
                  </div>
                )}
              </td>
              <td>{d.attempts}</td>
              <td className="small">
                {d.last_status ? `HTTP ${d.last_status}` : (d.last_error ?? "—")}
                {d.last_duration_ms !== null && ` · ${d.last_duration_ms} ms`}
              </td>
              <td className="small">
                <DateTime value={d.created_at} timeZone={tz} />
              </td>
              <td className="actions">
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={replay.pending}
                  onClick={async () => {
                    await replay.run(() => post(`/webhook-deliveries/${d.id}/replay`));
                    await log.reload();
                  }}
                >
                  Send again
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
