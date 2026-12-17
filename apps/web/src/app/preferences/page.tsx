"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { PublicCard } from "@/components/public-card";
import { ErrorAlert, Notice } from "@/components/ui";
import { post } from "@/lib/api";
import { useAction } from "@/lib/use-async";

type Choice = "opted_in" | "opted_out";
interface Preferences {
  organization: string;
  brand: string | null;
  first_name: string | null;
  email: string | null;
  phone: string | null;
  channels: Partial<Record<"email" | "sms" | "whatsapp", { status: string; suppressed: boolean }>>;
  topics: { id: string; name: string; description: string | null; channel: string; status: string }[];
}
const CHANNEL = { email: "Email", sms: "SMS", whatsapp: "WhatsApp" } as const;

/** Preference centre: opened from a signed link; changes go into the consent ledger. */
function PreferenceCentre() {
  const token = useSearchParams().get("token");
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [channels, setChannels] = useState<Record<string, Choice>>({});
  const [topics, setTopics] = useState<Record<string, Choice>>({});
  const [saved, setSaved] = useState(false);
  const load = useAction();
  const save = useAction();

  const apply = (p: Preferences) => {
    setPrefs(p);
    setChannels(
      Object.fromEntries(
        Object.entries(p.channels).map(([k, v]) => [k, v!.status === "opted_in" ? "opted_in" : "opted_out"]),
      ),
    );
    setTopics(
      Object.fromEntries(p.topics.map((t) => [t.id, t.status === "opted_in" ? "opted_in" : "opted_out"])),
    );
  };
  useEffect(() => {
    if (token)
      void load
        .run(() => post<Preferences>("/public/preferences/view", { token }))
        .then((p) => p && apply(p));
  }, [token]);

  if (!token || load.error)
    return (
      <PublicCard title="Your preferences">
        {load.error ? (
          <ErrorAlert error={load.error} />
        ) : (
          <p>This link is incomplete. Open the link from the email again.</p>
        )}
      </PublicCard>
    );
  if (!prefs)
    return (
      <PublicCard title="Your preferences">
        <p className="muted">Loading…</p>
      </PublicCard>
    );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaved(false);
    // Send only what changed, so nothing is recorded that the person did not choose.
    const changed = <T extends string>(now: Record<string, Choice>, before: (k: string) => string) =>
      Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== before(k))) as Partial<
        Record<T, Choice>
      >;
    const body = {
      token,
      channels: changed(channels, (k) =>
        prefs!.channels[k as "email"]?.status === "opted_in" ? "opted_in" : "opted_out",
      ),
      topics: changed(topics, (k) =>
        prefs!.topics.find((t) => t.id === k)?.status === "opted_in" ? "opted_in" : "opted_out",
      ),
    };
    const p = await save.run(() => post<Preferences>("/public/preferences", body));
    if (p) {
      apply(p);
      setSaved(true);
    }
  }

  const unsubscribeAll = () => {
    setChannels(Object.fromEntries(Object.keys(channels).map((k) => [k, "opted_out"])));
    setTopics(Object.fromEntries(Object.keys(topics).map((k) => [k, "opted_out"])));
  };

  return (
    <PublicCard brand={prefs.brand ?? prefs.organization} title="Your preferences">
      <p>
        {prefs.first_name ? `Hello ${prefs.first_name}. ` : ""}Choose what {prefs.brand ?? prefs.organization}{" "}
        may send you{prefs.email ? ` at ${prefs.email}` : ""}.
      </p>
      <form onSubmit={(e) => void submit(e)}>
        {Object.entries(prefs.channels).map(([ch, state]) => (
          <fieldset className="checks" key={ch}>
            <legend>{CHANNEL[ch as keyof typeof CHANNEL]}</legend>
            <label>
              <input
                type="checkbox"
                checked={channels[ch] === "opted_in"}
                disabled={state!.suppressed}
                onChange={(e) =>
                  setChannels({ ...channels, [ch]: e.target.checked ? "opted_in" : "opted_out" })
                }
              />{" "}
              Marketing messages by {CHANNEL[ch as keyof typeof CHANNEL].toLowerCase()}
            </label>
            {state!.suppressed && (
              <span className="small muted">This address is blocked from receiving messages.</span>
            )}
            {prefs.topics
              .filter((t) => t.channel === ch)
              .map((t) => (
                <label key={t.id} style={{ marginInlineStart: 24 }}>
                  <input
                    type="checkbox"
                    checked={topics[t.id] === "opted_in"}
                    disabled={channels[ch] !== "opted_in"}
                    onChange={(e) =>
                      setTopics({ ...topics, [t.id]: e.target.checked ? "opted_in" : "opted_out" })
                    }
                  />{" "}
                  {t.name}
                  {t.description && <span className="small muted"> · {t.description}</span>}
                </label>
              ))}
          </fieldset>
        ))}
        {Object.keys(prefs.channels).length === 0 && (
          <p className="muted">There is nothing to choose for you here.</p>
        )}
        <ErrorAlert error={save.error} />
        {saved && <Notice>Your preferences are saved.</Notice>}
        <div className="row">
          <button className="btn btn-primary" disabled={save.pending}>
            Save preferences
          </button>
          <button type="button" className="btn btn-ghost" onClick={unsubscribeAll}>
            Unsubscribe from everything
          </button>
        </div>
      </form>
    </PublicCard>
  );
}

export default function Page() {
  return (
    <Suspense>
      <PreferenceCentre />
    </Suspense>
  );
}
