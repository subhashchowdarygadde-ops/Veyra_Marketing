"use client";

import Link from "next/link";
import { post } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useAction } from "@/lib/use-async";
import { ErrorAlert } from "./ui";

const NAMES = { terms: "Terms of Service", privacy: "Privacy Policy" } as const;

/**
 * Asks for acceptance of new versions of the legal documents: the Terms and Privacy Policy for the
 * signed-in person, and the Data Processing Agreement for the organization (owners and admins).
 */
export function LegalUpdates() {
  const { me, organization, permissions, reload } = useSession();
  const user = useAction();
  const org = useAction();
  const pending = me.legal_pending ?? [];
  const dpa = organization.dpa_pending && permissions.has("org.settings.manage");
  if (!pending.length && !dpa) return null;

  return (
    <div className="stack legal-updates">
      {pending.length > 0 && (
        <div className="alert alert-info" role="status">
          <p>
            Please review and accept the{" "}
            {pending.map((d, i) => (
              <span key={d}>
                {i > 0 && " and "}
                <Link href={`/legal/${d}`} target="_blank">
                  {NAMES[d]}
                </Link>
              </span>
            ))}{" "}
            to keep using VEYRA Marketing.
          </p>
          <ErrorAlert error={user.error} />
          <button
            className="btn btn-sm"
            disabled={user.pending}
            onClick={async () => {
              if (await user.run(() => post("/me/legal-acceptances", { documents: pending }))) await reload();
            }}
          >
            I accept
          </button>
        </div>
      )}
      {dpa && (
        <div className="alert alert-info" role="status">
          <p>
            Please review and accept the{" "}
            <Link href="/legal/dpa" target="_blank">
              Data Processing Agreement
            </Link>{" "}
            on behalf of {organization.display_name}.
          </p>
          <ErrorAlert error={org.error} />
          <button
            className="btn btn-sm"
            disabled={org.pending}
            onClick={async () => {
              if (await org.run(() => post("/organization/agreements", { document: "dpa" }))) await reload();
            }}
          >
            Accept for the organization
          </button>
        </div>
      )}
    </div>
  );
}
