"use client";

import { useState, type FormEvent } from "react";
import { SendingModeNotice } from "@/components/sending-mode";
import { Badge, DateTime, EmptyState, ErrorAlert, Field, PageHeader } from "@/components/ui";
import { ApiError, del, get, post, type DnsRecord, type DnsStatus, type SendingDomain } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

const PURPOSE: Record<DnsRecord["purpose"], string> = {
  dkim: "DKIM signature",
  mail_from_mx: "Return path (MX)",
  mail_from_spf: "Return path (SPF)",
  dmarc: "DMARC policy",
};

function StatusBadge({ status, optional }: { status: DnsStatus; optional?: boolean }) {
  if (status === "verified") return <Badge kind="success">Verified</Badge>;
  if (status === "failed") return <Badge kind="danger">Failed</Badge>;
  return optional ? <Badge>Not found</Badge> : <Badge kind="warning">Pending</Badge>;
}

function recordStatus(d: SendingDomain, r: DnsRecord): DnsStatus {
  if (r.purpose === "dkim") return d.dkim_status;
  if (r.purpose === "dmarc") return d.dmarc_status;
  return d.mail_from_status;
}

export default function SendingDomainsPage() {
  const { permissions, allBrands } = useSession();
  const canManage = permissions.has("channels.manage");
  const domains = useLoad(() => get<SendingDomain[]>("/sending-domains"));
  const action = useAction();
  const [domain, setDomain] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};

  async function add(e: FormEvent) {
    e.preventDefault();
    const d = await action.run(() => post<SendingDomain>("/sending-domains", { domain }));
    if (d) {
      setDomain("");
      setOpen(d.id);
      await domains.reload();
    }
  }

  async function check(id: string) {
    if (await action.run(() => post(`/sending-domains/${id}/check`))) await domains.reload();
  }

  async function remove(d: SendingDomain) {
    if (!window.confirm(`Remove ${d.domain}? Emails can no longer be sent from it.`)) return;
    if (await action.run(() => del(`/sending-domains/${d.id}`))) await domains.reload();
  }

  async function copy(value: string) {
    await navigator.clipboard?.writeText(value).catch(() => undefined);
    setCopied(value);
  }

  return (
    <>
      <PageHeader
        title="Sending domains"
        description="Domains your emails are sent from. Publish the DNS records shown for each domain; we check them every hour for a week, or when you ask."
      />
      <SendingModeNotice />
      <ErrorAlert error={domains.error ?? action.error} />
      {canManage && allBrands && (
        <form className="section row" onSubmit={add} style={{ alignItems: "flex-end" }}>
          <div style={{ flex: 1 }}>
            <Field
              label="Domain"
              name="domain"
              error={fields.domain}
              hint="Use a domain you control, ideally a subdomain such as mail.example.com."
            >
              <input
                id="domain"
                required
                maxLength={253}
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="mail.example.com"
              />
            </Field>
          </div>
          <button
            className="btn btn-primary"
            type="submit"
            disabled={action.pending || !domain.trim()}
            style={{ marginBottom: 16 }}
          >
            Add domain
          </button>
        </form>
      )}
      <div className="section">
        {domains.data?.length === 0 ? (
          <EmptyState title="No sending domains yet">
            Add the domain your From addresses use. Emails can only be sent from verified domains.
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Domain</th>
                <th>Status</th>
                <th>DKIM</th>
                <th>Return path</th>
                <th>DMARC</th>
                <th>Last checked</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {domains.data?.map((d) => (
                <DomainRows
                  key={d.id}
                  d={d}
                  open={open === d.id}
                  onToggle={() => setOpen(open === d.id ? null : d.id)}
                  canManage={canManage}
                  busy={action.pending}
                  onCheck={() => void check(d.id)}
                  onRemove={() => void remove(d)}
                  onCopy={(v) => void copy(v)}
                  copied={copied}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

function DomainRows(props: {
  d: SendingDomain;
  open: boolean;
  onToggle: () => void;
  canManage: boolean;
  busy: boolean;
  onCheck: () => void;
  onRemove: () => void;
  onCopy: (v: string) => void;
  copied: string | null;
}) {
  const { d } = props;
  return (
    <>
      <tr>
        <td>
          <button className="link-button" onClick={props.onToggle} aria-expanded={props.open}>
            {d.domain}
          </button>{" "}
          {d.test_domain && <Badge>Test domain</Badge>}
        </td>
        <td>
          <StatusBadge status={d.status} />
        </td>
        <td>
          <StatusBadge status={d.dkim_status} />
        </td>
        <td>
          <StatusBadge status={d.mail_from_status} />
        </td>
        <td>
          <StatusBadge status={d.dmarc_status} optional />
        </td>
        <td className="small">
          <DateTime value={d.last_checked_at} />
        </td>
        <td className="actions">
          {props.canManage && (
            <>
              <button className="btn btn-sm" onClick={props.onCheck} disabled={props.busy}>
                Check now
              </button>
              <button className="btn btn-sm btn-ghost" onClick={props.onRemove} disabled={props.busy}>
                Remove
              </button>
            </>
          )}
        </td>
      </tr>
      {props.open && (
        <tr>
          <td colSpan={7}>
            <p className="small">
              Publish these records at your DNS provider. DKIM proves the emails are yours; the return path (
              {d.mail_from_domain}) receives bounces and passes SPF. DMARC is optional here, but mailbox
              providers expect it for bulk email.
            </p>
            <table className="table dns-records">
              <thead>
                <tr>
                  <th>Purpose</th>
                  <th>Type</th>
                  <th>Name</th>
                  <th>Value</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {d.records.map((r) => (
                  <tr key={`${r.purpose}-${r.name}`}>
                    <td>
                      {PURPOSE[r.purpose]}
                      {!r.required && <span className="muted"> (recommended)</span>}
                    </td>
                    <td>{r.type}</td>
                    <td>
                      <code>{r.name}</code>
                    </td>
                    <td>
                      <code className="dns-value">
                        {r.priority !== undefined ? `${r.priority} ` : ""}
                        {r.value}
                      </code>{" "}
                      <button
                        className="btn btn-sm btn-ghost"
                        type="button"
                        onClick={() => props.onCopy(r.value)}
                        aria-label={`Copy ${PURPOSE[r.purpose]} value`}
                      >
                        {props.copied === r.value ? "Copied" : "Copy"}
                      </button>
                    </td>
                    <td>
                      <StatusBadge status={recordStatus(d, r)} optional={!r.required} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {d.check_details.provider_error && (
              <p className="small error">Email provider: {d.check_details.provider_error}</p>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
