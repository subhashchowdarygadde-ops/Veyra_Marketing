"use client";

import { useMemo, useState, type FormEvent } from "react";
import { ApiError } from "@/lib/api";
import { countries, currencies, timeZones } from "@/lib/geo";
import { ErrorAlert, Field } from "./ui";

export interface OrgValues {
  display_name: string;
  legal_name: string;
  country: string;
  default_locale: string;
  time_zone: string;
  currency: string;
}

/** Organization settings form, shared by onboarding and Settings → Organization. */
export function OrgForm({
  initial,
  submitLabel,
  pending,
  error,
  onSubmit,
  disabled,
  beforeSubmit,
  submitDisabled,
}: {
  initial: OrgValues;
  submitLabel: string;
  pending: boolean;
  error: unknown;
  onSubmit: (v: OrgValues) => void;
  disabled?: boolean;
  /** Shown above the submit button (onboarding: the Data Processing Agreement). */
  beforeSubmit?: React.ReactNode;
  submitDisabled?: boolean;
}) {
  const [v, setV] = useState(initial);
  const countryList = useMemo(() => countries(), []);
  const currencyList = useMemo(() => currencies(), []);
  const zones = useMemo(() => timeZones(), []);
  const fields = error instanceof ApiError ? error.fieldErrors() : {};
  const set = (k: keyof OrgValues) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ ...v, legal_name: v.legal_name || v.display_name });
  }

  return (
    <form onSubmit={submit} noValidate>
      <ErrorAlert error={error} />
      <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="grid-2">
          <Field label="Organization name" name="display_name" error={fields.display_name}>
            <input id="display_name" required value={v.display_name} onChange={set("display_name")} />
          </Field>
          <Field
            label="Legal name"
            name="legal_name"
            error={fields.legal_name}
            hint="Used in email footers. Defaults to the organization name."
          >
            <input id="legal_name" value={v.legal_name} onChange={set("legal_name")} />
          </Field>
          <Field label="Country" name="country" error={fields.country}>
            <select
              id="country"
              required
              value={v.country}
              onChange={set("country")}
              aria-invalid={!!fields.country}
            >
              <option value="">Choose a country</option>
              {countryList.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Currency" name="currency" error={fields.currency}>
            <select
              id="currency"
              required
              value={v.currency}
              onChange={set("currency")}
              aria-invalid={!!fields.currency}
            >
              <option value="">Choose a currency</option>
              {currencyList.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Time zone"
            name="time_zone"
            error={fields.time_zone}
            hint="Schedules and reports use this time zone."
          >
            <select
              id="time_zone"
              required
              value={v.time_zone}
              onChange={set("time_zone")}
              aria-invalid={!!fields.time_zone}
            >
              <option value="">Choose a time zone</option>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Default language"
            name="default_locale"
            error={fields.default_locale}
            hint="A language tag such as en-GB, de-DE or hi-IN."
          >
            <input id="default_locale" required value={v.default_locale} onChange={set("default_locale")} />
          </Field>
        </div>
        {beforeSubmit}
        <button className="btn btn-primary" type="submit" disabled={pending || submitDisabled}>
          {pending ? "Saving…" : submitLabel}
        </button>
      </fieldset>
    </form>
  );
}
