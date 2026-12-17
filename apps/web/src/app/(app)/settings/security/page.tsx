"use client";

import { useState, type FormEvent } from "react";
import { Badge, DateTime, ErrorAlert, Field, Notice, PageHeader } from "@/components/ui";
import { del, get, patch, post, type SessionInfo } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction, useLoad } from "@/lib/use-async";

export default function SecurityPage() {
  const { me, reload } = useSession();
  const sessions = useLoad(() => get<SessionInfo[]>("/me/sessions"));
  const action = useAction();
  const [name, setName] = useState(me.name);
  const [saved, setSaved] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; otpauth_url: string } | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [password, setPassword] = useState("");

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    if (await action.run(() => patch("/me", { name }))) {
      setSaved(true);
      await reload();
    }
  }

  async function startMfa() {
    const s = await action.run(() => post<{ secret: string; otpauth_url: string }>("/me/mfa/setup"));
    if (s) setSetup(s);
  }

  async function enableMfa(e: FormEvent) {
    e.preventDefault();
    const r = await action.run(() =>
      post<{ recovery_codes: string[] }>("/me/mfa/enable", { code: code.trim() }),
    );
    if (r) {
      setRecovery(r.recovery_codes);
      setSetup(null);
      setCode("");
      await reload();
    }
  }

  async function disableMfa(e: FormEvent) {
    e.preventDefault();
    if (await action.run(() => post("/me/mfa/disable", { password }))) {
      setPassword("");
      await reload();
    }
  }

  async function revoke(id: string) {
    await action.run(() => del(`/me/sessions/${id}`));
    await sessions.reload();
  }

  return (
    <>
      <PageHeader title="Your account" description={me.email} />
      <ErrorAlert error={action.error ?? sessions.error} />
      <form className="section" onSubmit={saveProfile}>
        <h2>Profile</h2>
        {saved && <Notice>Saved.</Notice>}
        <Field label="Name" name="profile-name">
          <input id="profile-name" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={action.pending}>
          Save
        </button>
      </form>

      <div className="section">
        <h2>
          Two-step verification{" "}
          {me.mfa_enabled ? <Badge kind="success">On</Badge> : <Badge kind="warning">Off</Badge>}
        </h2>
        {recovery && (
          <>
            <Notice kind="warning">
              Save these recovery codes somewhere safe. Each works once if you lose your phone. They won't be
              shown again.
            </Notice>
            <div className="code-block mono" data-testid="recovery-codes">
              {recovery.join("  ")}
            </div>
          </>
        )}
        {!me.mfa_enabled && !setup && (
          <>
            <p>
              Use an authenticator app (such as 1Password, Google Authenticator or Microsoft Authenticator)
              for a code at each sign-in.
            </p>
            <button className="btn btn-primary" onClick={() => void startMfa()} disabled={action.pending}>
              Set up
            </button>
          </>
        )}
        {setup && (
          <form onSubmit={enableMfa}>
            <p>
              In your authenticator app, add an account with this setup key, or open the link on a device that
              has the app:
            </p>
            <div className="code-block mono" data-testid="mfa-secret">
              {setup.secret}
            </div>
            <p className="small">
              <a href={setup.otpauth_url}>Open in authenticator app</a>
            </p>
            <Field label="Code from the app" name="mfa-code">
              <input
                id="mfa-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </Field>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={action.pending || code.trim().length !== 6}
            >
              Turn on
            </button>
          </form>
        )}
        {me.mfa_enabled && (
          <form onSubmit={disableMfa} className="row" style={{ alignItems: "flex-end" }}>
            <Field label="Current password" name="mfa-password">
              <input
                id="mfa-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            <button
              className="btn btn-danger"
              type="submit"
              disabled={action.pending || !password}
              style={{ marginBottom: 16 }}
            >
              Turn off
            </button>
          </form>
        )}
      </div>

      <div className="section">
        <h2>Signed-in sessions</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Device</th>
              <th>IP</th>
              <th>Last active</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {sessions.data?.map((s) => (
              <tr key={s.id}>
                <td className="small">
                  {s.user_agent ?? "Unknown"} {s.current && <Badge kind="accent">This device</Badge>}
                </td>
                <td className="small mono">{s.ip ?? "—"}</td>
                <td className="small">
                  <DateTime value={s.last_seen_at} />
                </td>
                <td className="actions">
                  {!s.current && (
                    <button className="btn btn-sm btn-ghost" onClick={() => void revoke(s.id)}>
                      Sign out
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
