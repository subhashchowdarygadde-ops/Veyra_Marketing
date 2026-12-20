/**
 * Internal notifications (a journey step that emails team members about a contact). The subject and
 * message are plain text with a fixed set of placeholders, replaced by the contact's values: nothing
 * else is evaluated, so a notification can never run code.
 */
export const NOTIFY_PLACEHOLDERS = [
  "contact.email",
  "contact.first_name",
  "contact.last_name",
  "contact.company_name",
  "contact.job_title",
  "journey.name",
] as const;
export type NotifyValues = Partial<Record<(typeof NOTIFY_PLACEHOLDERS)[number], string | null>>;

const TOKEN = /\{\{\s*([a-z_.]+)\s*\}\}/g;

/** Replaces the known placeholders; unknown ones are left as written. */
export function fillPlaceholders(text: string, values: NotifyValues): string {
  return text.replace(TOKEN, (whole, key: string) =>
    (NOTIFY_PLACEHOLDERS as readonly string[]).includes(key)
      ? (values[key as keyof NotifyValues] ?? "")
      : whole,
  );
}

/** The notification email: subject on one line, then the message, then a link to the contact. */
export function notificationEmail(
  node: { subject: string; message: string },
  values: NotifyValues,
  contactUrl: string,
): { subject: string; text: string } {
  const subject = fillPlaceholders(node.subject, values)
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 200);
  const body = fillPlaceholders(node.message, values).trim();
  return {
    subject: subject || "Journey notification",
    text: [
      body,
      body ? "" : null,
      `Contact: ${values["contact.email"] ?? "(no email)"}`,
      `Journey: ${values["journey.name"] ?? ""}`,
      contactUrl,
      "",
      "You get this because a journey step names you. Ask whoever edits the journey to remove you.",
    ]
      .filter((l) => l !== null)
      .join("\n"),
  };
}
