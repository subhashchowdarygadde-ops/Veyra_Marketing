"use client";

import type { ReactNode } from "react";
import { ApiError } from "@/lib/api";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

export function Field({
  label,
  name,
  error,
  hint,
  children,
}: {
  label: string;
  name: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      {children}
      {hint && !error && (
        <span className="hint" id={`${name}-hint`}>
          {hint}
        </span>
      )}
      {error && (
        <span className="error" id={`${name}-error`} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** Shows an API error with its request id, so support can find it in the logs. */
export function ErrorAlert({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : "Something went wrong. Try again.";
  const requestId = error instanceof ApiError ? error.requestId : undefined;
  return (
    <div className="alert alert-error" role="alert">
      {message}
      {requestId && <span className="small"> · Request {requestId}</span>}
    </div>
  );
}

export function Notice({
  kind = "success",
  children,
}: {
  kind?: "success" | "info" | "warning";
  children: ReactNode;
}) {
  return (
    <div className={`alert alert-${kind}`} role="status">
      {children}
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Badge({
  kind,
  children,
}: {
  kind?: "accent" | "success" | "danger" | "warning";
  children: ReactNode;
}) {
  return <span className={`badge${kind ? ` badge-${kind}` : ""}`}>{children}</span>;
}

/** Locale-aware date and time in the viewer's browser locale and the given time zone. */
export function DateTime({ value, timeZone }: { value: string | null; timeZone?: string }) {
  if (!value) return <span className="muted">—</span>;
  const d = new Date(value);
  return (
    <time dateTime={value} title={d.toISOString()}>
      {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone }).format(d)}
    </time>
  );
}
