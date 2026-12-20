"use client";

import { useEffect, useRef, useState } from "react";
import { ErrorAlert, Field, Notice } from "@/components/ui";
import { ApiError, post, type PublicForm } from "@/lib/api";
import { useAction } from "@/lib/use-async";

const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];

type PublicField = PublicForm["fields"][number];

/** Same rule as the API (forms domain, isShown): a condition on an earlier choice field. */
function shown(f: PublicField, values: Record<string, unknown>) {
  if (!f.show_if) return true;
  const v = values[f.show_if.field];
  const given = Array.isArray(v) ? v.map(String) : v === undefined || v === null ? [] : [String(v)];
  return f.show_if.values.some((x) => given.includes(x));
}

function isEmpty(v: unknown) {
  return (
    v === undefined ||
    v === null ||
    v === false ||
    (typeof v === "string" && v.trim() === "") ||
    (Array.isArray(v) && v.length === 0)
  );
}

/**
 * Renders a published form for visitors and submits it. Used by the hosted page and by landing
 * pages, which pass their id so their analytics count the submission.
 */
export function PublicFormView({ form, landingPageId }: { form: PublicForm; landingPageId?: string }) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [done, setDone] = useState<string | null>(null);
  const hp = useRef<HTMLInputElement>(null);
  const shownAt = useRef(Date.now());
  const submit = useAction();
  const [step, setStep] = useState(0);
  const [missing, setMissing] = useState<Record<string, string>>({});
  const errors = {
    ...(submit.error instanceof ApiError ? submit.error.fieldErrors() : {}),
    ...missing,
  };
  // When the API refuses an answer, show the first step with something to fix.
  useEffect(() => {
    if (!(submit.error instanceof ApiError)) return;
    const bad = submit.error.fieldErrors();
    const first = form.fields.find((f) => bad[f.id] !== undefined);
    if (first) setStep(first.step ?? 0);
  }, [submit.error, form.fields]);
  const steps = Math.max(0, ...form.fields.map((f) => f.step ?? 0)) + 1;
  const visible = form.fields.filter((f) => (f.step ?? 0) === step && shown(f, values));
  const last = step === steps - 1;

  /** Required answers of this step, checked before moving on (the API checks everything again). */
  function checkStep() {
    const out: Record<string, string> = {};
    for (const f of visible)
      if (f.required && isEmpty(values[f.id]))
        out[f.id] = f.type === "consent" ? "Tick the box to continue" : "This field is required";
    setMissing(out);
    return Object.keys(out).length === 0;
  }
  useEffect(() => {
    shownAt.current = Date.now();
  }, []);
  const set = (id: string, v: unknown) => setValues((x) => ({ ...x, [id]: v }));

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!last) {
      if (checkStep()) setStep(step + 1);
      return;
    }
    setMissing({});
    const answers = Object.fromEntries(
      Object.entries(values).filter(([id]) => {
        const f = form.fields.find((x) => x.id === id);
        return f ? shown(f, values) : false;
      }),
    );
    const params = new URLSearchParams(window.location.search);
    const utm = Object.fromEntries(
      UTM.filter((k) => params.get(k)).map((k) => [k, params.get(k)!.slice(0, 200)]),
    );
    const res = await submit.run(() =>
      post<{ status: string; message: string; redirect_url: string | null }>(
        `/public/forms/${form.key}/submit`,
        {
          values: answers,
          utm,
          page_url: landingPageId ? window.location.href : document.referrer || window.location.href,
          ...(landingPageId ? { landing_page_id: landingPageId } : {}),
          _hp: hp.current?.value || undefined,
          elapsed_ms: Date.now() - shownAt.current,
        },
      ),
    );
    if (!res) return;
    if (res.redirect_url && res.status === "accepted") window.location.assign(res.redirect_url);
    else setDone(res.message);
  }

  if (done) return <Notice>{done}</Notice>;
  return (
    <form onSubmit={(e) => void onSubmit(e)} noValidate aria-label={form.title ?? "Sign-up form"}>
      {form.description && <p>{form.description}</p>}
      {steps > 1 && (
        <p className="small muted" aria-live="polite">
          Step {step + 1} of {steps}
          {form.step_titles?.[step] ? `: ${form.step_titles[step]}` : ""}
        </p>
      )}
      {submit.error instanceof ApiError && submit.error.status === 422 ? (
        <div className="alert alert-error" role="alert">
          {submit.error.message}
        </div>
      ) : (
        <ErrorAlert error={submit.error} />
      )}
      {/* Honeypot: hidden from people and screen readers; bots fill it in. */}
      <div
        aria-hidden="true"
        style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}
      >
        <label>
          Leave this empty
          <input ref={hp} type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      {visible.map((f) => {
        const name = `field-${f.id}`;
        const label = `${f.label}${f.required ? " *" : ""}`;
        if (f.type === "consent" || f.type === "checkbox")
          return (
            <div className="field" key={f.id}>
              <label className="row" style={{ alignItems: "flex-start" }}>
                <input
                  type="checkbox"
                  id={name}
                  checked={Boolean(values[f.id])}
                  onChange={(e) => set(f.id, e.target.checked)}
                  aria-invalid={Boolean(errors[f.id])}
                />{" "}
                <span>{f.consent_text ?? label}</span>
              </label>
              {errors[f.id] && (
                <span className="error" role="alert">
                  {errors[f.id]}
                </span>
              )}
            </div>
          );
        if (f.type === "radio" || f.type === "checkboxes")
          return (
            <fieldset className="checks" key={f.id} aria-invalid={Boolean(errors[f.id])}>
              <legend>{label}</legend>
              {f.options?.map((o) => {
                const current = values[f.id];
                const checked =
                  f.type === "radio"
                    ? current === o.value
                    : Array.isArray(current) && current.includes(o.value);
                return (
                  <label key={o.value}>
                    <input
                      type={f.type === "radio" ? "radio" : "checkbox"}
                      name={name}
                      checked={checked}
                      onChange={(e) => {
                        if (f.type === "radio") set(f.id, o.value);
                        else {
                          const list = Array.isArray(current) ? (current as string[]) : [];
                          set(
                            f.id,
                            e.target.checked ? [...list, o.value] : list.filter((v) => v !== o.value),
                          );
                        }
                      }}
                    />{" "}
                    {o.label}
                  </label>
                );
              })}
              {errors[f.id] && (
                <span className="error" role="alert">
                  {errors[f.id]}
                </span>
              )}
            </fieldset>
          );
        return (
          <Field key={f.id} label={label} name={name} error={errors[f.id]} hint={f.help ?? undefined}>
            {f.type === "textarea" ? (
              <textarea
                id={name}
                rows={4}
                placeholder={f.placeholder ?? undefined}
                value={(values[f.id] as string) ?? ""}
                onChange={(e) => set(f.id, e.target.value)}
              />
            ) : f.type === "select" ? (
              <select
                id={name}
                value={(values[f.id] as string) ?? ""}
                onChange={(e) => set(f.id, e.target.value)}
              >
                <option value="">Choose…</option>
                {f.options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={name}
                type={f.type === "email" ? "email" : f.type === "phone" ? "tel" : "text"}
                autoComplete={f.type === "email" ? "email" : f.type === "phone" ? "tel" : undefined}
                placeholder={f.placeholder ?? undefined}
                value={(values[f.id] as string) ?? ""}
                onChange={(e) => set(f.id, e.target.value)}
                aria-invalid={Boolean(errors[f.id])}
              />
            )}
          </Field>
        );
      })}
      <div className="row">
        {step > 0 && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setMissing({});
              setStep(step - 1);
            }}
          >
            Back
          </button>
        )}
        <button className="btn btn-primary" disabled={submit.pending}>
          {last ? form.submit_label : "Next"}
        </button>
      </div>
    </form>
  );
}
