"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { PublicFormView } from "@/components/public-form";
import { ErrorAlert } from "@/components/ui";
import { get, post, type PublicForm } from "@/lib/api";

/**
 * The interactive part of a published landing page: counts the view (cookieless; see the API's page
 * analytics) and fills the form placeholders (<div data-veyra-form="key">) with the real forms, each
 * loaded by its public key as on its hosted page.
 */
export function PageForms({
  keys,
  pageId,
  viewPath,
}: {
  keys: string[];
  pageId: string;
  /** /public/pages/{org}/{slug}/view */
  viewPath: string;
}) {
  const [slots, setSlots] = useState<{ key: string; el: Element }[]>([]);
  useEffect(() => {
    const utm = new URLSearchParams(window.location.search).get("utm_source");
    void post(viewPath, {
      ...(document.referrer ? { referrer: document.referrer.slice(0, 2000) } : {}),
      ...(utm ? { utm_source: utm.slice(0, 200) } : {}),
    }).catch(() => undefined);
  }, [viewPath]);
  useEffect(() => {
    setSlots(
      [...document.querySelectorAll("[data-veyra-form]")]
        .map((el) => ({ key: el.getAttribute("data-veyra-form") ?? "", el }))
        .filter((s) => keys.includes(s.key)),
    );
  }, [keys]);
  return (
    <>
      {slots.map((s, i) => createPortal(<PageForm formKey={s.key} pageId={pageId} />, s.el, `${s.key}-${i}`))}
    </>
  );
}

function PageForm({ formKey, pageId }: { formKey: string; pageId: string }) {
  const [form, setForm] = useState<PublicForm | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    get<PublicForm>(`/public/forms/${encodeURIComponent(formKey)}`).then(setForm, setError);
  }, [formKey]);
  if (error) return <ErrorAlert error={error} />;
  if (!form) return <p className="small muted">Loading the form…</p>;
  return (
    <div className="landing-form">
      {form.title && <h2>{form.title}</h2>}
      <PublicFormView form={form} landingPageId={pageId} />
    </div>
  );
}
