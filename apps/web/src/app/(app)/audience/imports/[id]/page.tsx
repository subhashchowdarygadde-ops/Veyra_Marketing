"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { BASIS_LABELS, CHANNEL_LABELS, IMPORT_TARGETS, ImportStatusBadge } from "@/components/audience";
import { DateTime, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import {
  ApiError,
  get,
  patch,
  post,
  type Channel,
  type ContactImport,
  type ContactList,
  type CustomField,
  type ImportOptions,
  type ImportRowError,
} from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const ACTIVE = new Set(["queued", "running"]);
type ConsentChoice = "none" | "opted_in" | "opted_out";

export default function ImportPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useSession();
  const imp = useLoad(() => get<ContactImport>(`/imports/${id}`), [id]);
  const fields = useLoad(() => get<CustomField[]>("/custom-fields"));
  const lists = useLoad(() => get<ContactList[]>("/lists"));
  const errors = useLoad(
    () =>
      imp.data && imp.data.failed_count > 0
        ? get<ImportRowError[]>(`/imports/${id}/errors?limit=100`)
        : Promise.resolve([] as ImportRowError[]),
    [id, imp.data?.failed_count],
  );
  const action = useAction();
  const fieldErrors = action.error instanceof ApiError ? action.error.fieldErrors() : {};
  const [preview, setPreview] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [options, setOptions] = useState<ImportOptions | null>(null);
  const [consent, setConsent] = useState<ConsentChoice>("none");
  const [channel, setChannel] = useState<Channel>("email");
  const [basis, setBasis] = useState("consent");
  const [tagNames, setTagNames] = useState("");
  const [attestation, setAttestation] = useState({ wording: "", collected_via: "", collected_on: "" });
  const [confirmed, setConfirmed] = useState(false);

  const i = imp.data;
  // Fill the form once from the server's suggestion.
  useEffect(() => {
    if (!i || options) return;
    setMapping(i.mapping);
    setOptions(i.options);
    setTagNames(i.options.tag_names.join(", "));
    if (i.options.consent) {
      setConsent(i.options.consent.status);
      setChannel(i.options.consent.channel);
      setBasis(i.options.consent.basis ?? "consent");
    }
    if (i.preview) setPreview(i.preview);
  }, [i, options]);

  // Follow progress while the worker runs the import.
  const status = i?.status;
  const reload = imp.reload;
  useEffect(() => {
    if (!status || !ACTIVE.has(status)) return;
    const t = setInterval(() => void reload(), 2000);
    return () => clearInterval(t);
  }, [status, reload]);

  // The preview comes with the create response only; the imports page keeps it for this tab.
  useEffect(() => {
    const raw = sessionStorage.getItem(`import-preview:${id}`);
    if (raw && !preview.length) setPreview(JSON.parse(raw) as string[][]);
  }, [id, preview.length]);

  if (!i || !options) return <ErrorAlert error={imp.error} />;

  const targets = [
    ...IMPORT_TARGETS,
    ...(fields.data ?? [])
      .filter((f) => !f.archived_at)
      .map((f) => ({ value: `attributes.${f.key}`, label: `${f.label} (custom field)` })),
  ];
  const editable = i.status === "uploaded";
  const optingIn = consent === "opted_in";
  const canOptIn = permissions.has("compliance.manage");

  function body() {
    return {
      mapping: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)),
      options: {
        mode: options!.mode,
        blank_values: options!.blank_values,
        tag_names: tagNames
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        list_id: options!.list_id,
        consent:
          consent === "none"
            ? null
            : { channel, status: consent, basis: consent === "opted_in" ? basis : null },
      },
    };
  }

  async function start(e: FormEvent) {
    e.preventDefault();
    const ok = await action.run(async () => {
      await patch(`/imports/${id}`, body());
      return post(`/imports/${id}/start`, {
        attestation: optingIn
          ? {
              wording: attestation.wording,
              collected_via: attestation.collected_via,
              collected_on: attestation.collected_on || null,
            }
          : null,
      });
    });
    if (ok) await imp.reload();
  }

  async function cancel() {
    if (await action.run(() => post(`/imports/${id}/cancel`))) await imp.reload();
  }

  const done = i.processed_rows;
  const pct = i.total_rows ? Math.min(100, Math.round((done / i.total_rows) * 100)) : 0;

  return (
    <>
      <PageHeader
        title={i.filename}
        description={`${i.total_rows.toLocaleString()} rows · ${i.columns.length} columns`}
        actions={
          <>
            <ImportStatusBadge status={i.status} />
            <Link className="btn btn-sm" href="/audience/imports">
              All imports
            </Link>
          </>
        }
      />
      <ErrorAlert error={action.error ?? errors.error} />

      {editable ? (
        <form onSubmit={start} aria-label="Map columns and start">
          <section className="section">
            <h2>Columns</h2>
            <p className="small muted">
              Choose the contact field for each column. Map at least email, phone or external id: that is how
              existing contacts are recognised.
            </p>
            {fieldErrors.mapping && (
              <p className="error" role="alert">
                {fieldErrors.mapping}
              </p>
            )}
            <table className="table">
              <thead>
                <tr>
                  <th>Column in your file</th>
                  <th>Example</th>
                  <th>Contact field</th>
                </tr>
              </thead>
              <tbody>
                {i.columns.map((col, idx) => (
                  <tr key={idx}>
                    <td>{col}</td>
                    <td className="muted small">{preview[0]?.[idx] ?? ""}</td>
                    <td>
                      <select
                        aria-label={`Field for column ${col}`}
                        value={mapping[String(idx)] ?? ""}
                        onChange={(e) => setMapping({ ...mapping, [String(idx)]: e.target.value })}
                      >
                        <option value="">Don&apos;t import</option>
                        {targets.map((t) => (
                          <option
                            key={t.value}
                            value={t.value}
                            disabled={Object.entries(mapping).some(
                              ([k, v]) => v === t.value && k !== String(idx),
                            )}
                          >
                            {t.label}
                          </option>
                        ))}
                      </select>
                      {fieldErrors[`mapping.${idx}`] && (
                        <span className="error" role="alert">
                          {fieldErrors[`mapping.${idx}`]}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="section">
            <h2>Options</h2>
            <div className="grid-2">
              <Field label="Contacts that already exist" name="imp-mode">
                <select
                  id="imp-mode"
                  value={options.mode}
                  onChange={(e) => setOptions({ ...options, mode: e.target.value as ImportOptions["mode"] })}
                >
                  <option value="upsert">Update them, and add new contacts</option>
                  <option value="create_only">Leave them as they are, only add new contacts</option>
                  <option value="update_only">Update them, don&apos;t add new contacts</option>
                </select>
              </Field>
              <Field label="Empty cells" name="imp-blank">
                <select
                  id="imp-blank"
                  value={options.blank_values}
                  onChange={(e) =>
                    setOptions({ ...options, blank_values: e.target.value as ImportOptions["blank_values"] })
                  }
                >
                  <option value="ignore">Keep the contact&apos;s current value</option>
                  <option value="clear">Clear the contact&apos;s value</option>
                </select>
              </Field>
              <Field
                label="Tag every imported contact"
                name="imp-tags"
                hint="Comma separated; new tags are created"
              >
                <input
                  id="imp-tags"
                  maxLength={500}
                  value={tagNames}
                  onChange={(e) => setTagNames(e.target.value)}
                />
              </Field>
              <Field
                label="Add every imported contact to a list"
                name="imp-list"
                error={fieldErrors["options.list_id"]}
              >
                <select
                  id="imp-list"
                  value={options.list_id ?? ""}
                  onChange={(e) => setOptions({ ...options, list_id: e.target.value || null })}
                >
                  <option value="">No list</option>
                  {lists.data?.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </section>

          <section className="section">
            <h2>Marketing consent</h2>
            <p className="small muted">
              Imported contacts can&apos;t receive marketing until they have opted in. Only record an opt-in
              if these people agreed to it. An opt-in never overrides a contact&apos;s earlier opt-out.
            </p>
            <div className="grid-2">
              <Field label="Record for every contact" name="imp-consent">
                <select
                  id="imp-consent"
                  value={consent}
                  onChange={(e) => setConsent(e.target.value as ConsentChoice)}
                >
                  <option value="none">Nothing (no change to consent)</option>
                  <option value="opted_in" disabled={!canOptIn}>
                    Opted in{canOptIn ? "" : " (needs the compliance permission)"}
                  </option>
                  <option value="opted_out">Opted out</option>
                </select>
              </Field>
              {consent !== "none" && (
                <Field label="Channel" name="imp-channel">
                  <select
                    id="imp-channel"
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as Channel)}
                  >
                    {Object.entries(CHANNEL_LABELS).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              {optingIn && (
                <Field label="Basis" name="imp-basis">
                  <select id="imp-basis" value={basis} onChange={(e) => setBasis(e.target.value)}>
                    {Object.entries(BASIS_LABELS).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
            {optingIn && (
              <>
                <Field
                  label="Consent wording the contacts agreed to"
                  name="imp-wording"
                  error={fieldErrors.attestation ?? fieldErrors["attestation.wording"]}
                >
                  <textarea
                    id="imp-wording"
                    required
                    minLength={10}
                    maxLength={2000}
                    value={attestation.wording}
                    onChange={(e) => setAttestation({ ...attestation, wording: e.target.value })}
                  />
                </Field>
                <div className="grid-2">
                  <Field
                    label="Where and how it was collected"
                    name="imp-via"
                    error={fieldErrors["attestation.collected_via"]}
                  >
                    <input
                      id="imp-via"
                      required
                      minLength={3}
                      maxLength={500}
                      value={attestation.collected_via}
                      onChange={(e) => setAttestation({ ...attestation, collected_via: e.target.value })}
                    />
                  </Field>
                  <Field label="When (optional)" name="imp-on">
                    <input
                      id="imp-on"
                      type="date"
                      value={attestation.collected_on}
                      onChange={(e) => setAttestation({ ...attestation, collected_on: e.target.value })}
                    />
                  </Field>
                </div>
                <label className="row small">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />{" "}
                  I confirm these contacts agreed to receive marketing as described. This is kept as proof
                  with each contact&apos;s consent history.
                </label>
              </>
            )}
          </section>
          <div className="row">
            <button
              className="btn btn-primary"
              type="submit"
              disabled={action.pending || (optingIn && !confirmed)}
            >
              Start import
            </button>
            <button className="btn" type="button" onClick={() => void cancel()} disabled={action.pending}>
              Discard
            </button>
          </div>
        </form>
      ) : (
        <section className="section" aria-label="Progress">
          {ACTIVE.has(i.status) && (
            <>
              <div
                className="progress"
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div style={{ width: `${pct}%` }} />
              </div>
              <p className="small muted">
                {done.toLocaleString()} of {i.total_rows.toLocaleString()} rows processed. You can leave this
                page; the import keeps running.
              </p>
              <button className="btn btn-sm" onClick={() => void cancel()} disabled={action.pending}>
                Cancel import
              </button>
            </>
          )}
          {i.status === "failed" && i.error && <div className="alert alert-error">{i.error}</div>}
          {i.status === "completed" && (
            <Notice>
              Import finished <DateTime value={i.finished_at} />.
            </Notice>
          )}
          <dl className="stats">
            <div>
              <dt>Created</dt>
              <dd>{i.created_count.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Updated</dt>
              <dd>{i.updated_count.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Skipped</dt>
              <dd>{i.skipped_count.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Failed</dt>
              <dd>{i.failed_count.toLocaleString()}</dd>
            </div>
          </dl>
          {i.consent_kept_count > 0 && (
            <p className="small">
              {i.consent_kept_count.toLocaleString()} contacts had opted out before, so their opt-out was
              kept.
            </p>
          )}
        </section>
      )}

      {i.failed_count > 0 && (
        <section className="section" aria-label="Rows that failed">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2>Rows that failed</h2>
            {i.error_report_available && (
              <a className="btn btn-sm" href={`/api/v1/imports/${id}/error-report`}>
                Download rows that failed (CSV)
              </a>
            )}
          </div>
          <table className="table small">
            <thead>
              <tr>
                <th>Row</th>
                <th>Problem</th>
              </tr>
            </thead>
            <tbody>
              {errors.data?.map((e) => (
                <tr key={e.row_number}>
                  <td>{e.row_number}</td>
                  <td>
                    {e.errors.map((x) => (x.field ? `${x.field}: ${x.message}` : x.message)).join("; ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {i.failed_count > (errors.data?.length ?? 0) && (
            <p className="small muted">Showing the first {errors.data?.length ?? 0} rows that failed.</p>
          )}
        </section>
      )}
    </>
  );
}
