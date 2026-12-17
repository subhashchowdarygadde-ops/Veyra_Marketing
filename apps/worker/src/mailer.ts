import nodemailer from "nodemailer";
import type { Mailer } from "./tasks/system-email.js";

export function smtpMailer(url: string): Mailer {
  const transport = nodemailer.createTransport(url);
  return {
    async send(m) {
      await transport.sendMail({
        from: m.from,
        to: m.to,
        subject: m.subject,
        text: m.text,
        headers: { "X-VEYRA-Template": m.template },
      });
    },
  };
}

/** Development only: prints the email (links included) to the worker log. */
export function logMailer(log: (msg: string) => void): Mailer {
  return {
    async send(m) {
      log(`[email:${m.template}] to=${m.to} subject="${m.subject}"\n${m.text}`);
    },
  };
}
