"use client";

import { useState, type FormEvent } from "react";
import { Badge, DateTime, EmptyState, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import { ApiError, del, get, post, type PageDomain } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

/** Custom domains for landing pages (5c): add a host, publish two DNS records, verify. */
export default function PageDomainsPage() {
  const { permissions, organization } = useSession();
  const canManage = permissions.has("channels.manage");
  const domains = useLoad(() => get<PageDomain[]>("/page-domains"));
  const action = useAction();
  const [hostname, setHostname] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const fields = action.error instanceof ApiError ? action.error.fieldErrors() : {};

  async function add(e: FormEvent) {
    e.preventDefault();
    if (await action.run(() => post("/page-domains", { hostname }))) {
      setHostname("");
      await domains.reload();
    }
  }
  async function verify(id: string) {
    if (await action.run(() => post(`/page-domains/${id}/verify`))) await domains.reload();
  }
  async function remove(id: string) {
    if (await action.run(() => del(`/page-domains/${id}`))) {
      setRemoving(null);
      await domains.reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Domains"
        description="Serve landing pages on your own domain, such as offers.example.com. Then choose the domain on each page's Address and search tab."
      />
      <ErrorAlert error={domains.error ?? action.error} />
      <Notice>
        Verification checks a TXT record that proves the domain is yours. Visitors reach your pages once the
        CNAME record points at VEYRA and the hosting has issued the domain&apos;s certificate, which happens
        automatically when VEYRA&apos;s pages hosting is deployed.
      </Notice>
      {canManage && (
        <form className="section row" style={{ alignItems: "flex-end" }} onSubmit={add}>
          <Field label="Domain" name="domain-host" error={fields.hostname}>
            <input
              id="domain-host"
              value={hostname}
              maxLength={253}
              placeholder="offers.example.com"
              onChange={(e) => setHostname(e.target.value)}
            />
          </Field>
          <button className="btn btn-primary" type="submit" disabled={action.pending || !hostname.trim()}>
            Add domain
          </button>
        </form>
      )}
      <div className="section">
        {domains.data?.length === 0 ? (
          <EmptyState title="No domains yet">Pages use the VEYRA pages address until you add one.</EmptyState>
        ) : (
          domains.data?.map((d) => (
            <div key={d.id} className="card" style={{ marginBottom: 16 }} aria-label={d.hostname}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h3 style={{ margin: 0 }}>
                  {d.hostname}{" "}
                  {d.status === "verified" ? (
                    <Badge kind="success">Verified</Badge>
                  ) : (
                    <Badge kind="warning">Waiting for DNS</Badge>
                  )}
                </h3>
                {canManage && (
                  <div className="actions">
                    <button
                      className="btn btn-sm"
                      disabled={action.pending}
                      onClick={() => void verify(d.id)}
                    >
                      {d.status === "verified" ? "Check again" : "Verify"}
                    </button>
                    {removing === d.id ? (
                      <>
                        <button
                          className="btn btn-sm btn-danger"
                          disabled={action.pending}
                          onClick={() => void remove(d.id)}
                        >
                          Remove domain
                        </button>
                        <button className="btn btn-sm btn-ghost" onClick={() => setRemoving(null)}>
                          Keep
                        </button>
                      </>
                    ) : (
                      <button className="btn btn-sm btn-ghost" onClick={() => setRemoving(d.id)}>
                        Remove
                      </button>
                    )}
                  </div>
                )}
              </div>
              {d.last_error && (
                <p className="small" role="status">
                  {d.last_error}
                </p>
              )}
              {d.last_checked_at && (
                <p className="small muted">
                  Last checked <DateTime value={d.last_checked_at} timeZone={organization.time_zone} />
                </p>
              )}
              <table className="table">
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Name</th>
                    <th>Value</th>
                  </tr>
                </thead>
                <tbody>
                  {d.records.map((r) => (
                    <tr key={r.type}>
                      <td>{r.type}</td>
                      <td>
                        <code>{r.name}</code>
                      </td>
                      <td>
                        <code style={{ wordBreak: "break-all" }}>{r.value}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted">
                Removing a domain moves its pages back to the VEYRA pages address.
              </p>
            </div>
          ))
        )}
      </div>
    </>
  );
}
