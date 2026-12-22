"use client";

import { useState } from "react";
import { del, get, post, type ClosureView } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";
import { ErrorAlert, Field, Notice } from "./ui";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });

/**
 * Settings → Organization, owners only: closes the organization. It stops working at once and its
 * data is deleted after the grace period unless an owner reopens it.
 */
export function CloseOrganizationSection() {
  const { organization, roleKey } = useSession();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const action = useAction();
  if (roleKey !== "owner") return null;

  async function close() {
    if (await action.run(() => post("/organization/closure", { confirm_slug: confirm, password })))
      window.location.assign("/home");
  }

  return (
    <div className="section danger-zone">
      <h2>Close organization</h2>
      <p>
        Closing stops everything at once: no emails are sent, nothing is published, API keys stop working and
        members can no longer open any data. After 30 days every contact, campaign, page, file and setting of{" "}
        <strong>{organization.display_name}</strong> is permanently deleted. Until then an owner can reopen
        it. Export anything you need first.
      </p>
      {!open ? (
        <button className="btn btn-danger" onClick={() => setOpen(true)}>
          Close organization…
        </button>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void close();
          }}
        >
          <ErrorAlert error={action.error} />
          <Field label={`Type ${organization.slug} to confirm`} name="confirm-slug">
            <input
              id="confirm-slug"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field label="Your password" name="close-password">
            <input
              id="close-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <div className="row">
            <button
              type="submit"
              className="btn btn-danger"
              disabled={action.pending || confirm !== organization.slug || !password}
            >
              Close and delete after 30 days
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
              Keep it
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Shown instead of every page while the active organization is closed. */
export function ClosedOrganization() {
  const { organization, memberships } = useSession();
  const view = useLoad(() => get<ClosureView>("/organization/closure"), []);
  const action = useAction();
  const purgeAfter = view.data?.closure ? new Date(view.data.closure.purge_after) : null;

  async function reopen() {
    if (await action.run(() => del("/organization/closure"))) window.location.assign("/home");
  }

  return (
    <div className="section">
      <h1>{organization.display_name} is closed</h1>
      <Notice kind="warning">
        Nothing is sent or published and its data cannot be opened.{" "}
        {purgeAfter
          ? `All of its data will be permanently deleted on ${dateFormat.format(purgeAfter)}.`
          : "Its data is waiting to be deleted."}
      </Notice>
      <p>An owner can reopen the organization until then. Other members cannot.</p>
      <ErrorAlert error={action.error} />
      <div className="row">
        <button className="btn" disabled={action.pending} onClick={() => void reopen()}>
          Reopen organization
        </button>
        {memberships.filter((m) => m.status === "active").length > 1 && (
          <span className="small muted">Use the organization menu above to open another organization.</span>
        )}
      </div>
    </div>
  );
}
