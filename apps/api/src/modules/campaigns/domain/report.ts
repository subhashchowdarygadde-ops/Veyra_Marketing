/**
 * The campaign report's metric catalogue (ANL-01) and rates (ANL-02). Every number on the report
 * has an entry here, shown as its explanation. Pure.
 */

export interface MetricDefinition {
  label: string;
  /** How it is counted or computed. */
  formula: string;
  /** What to keep in mind when reading it. */
  caveat?: string;
}

export const METRIC_CATALOGUE: Record<string, MetricDefinition> = {
  recipients: {
    label: "Recipients",
    formula: "Contacts in the audience who could receive the email when sending started",
  },
  excluded: {
    label: "Left out",
    formula: "Contacts in the audience left out, with the reason (no consent, suppressed, frequency cap…)",
  },
  sent: {
    label: "Sent",
    formula: "Emails the email provider accepted",
    caveat: "In test mode emails go to the test inbox instead and count as sent",
  },
  delivered: {
    label: "Delivered",
    formula: "Emails the receiving mail server confirmed",
    caveat: "Only from the provider's delivery reports; an email without one is not counted",
  },
  delivery_rate: { label: "Delivery rate", formula: "Delivered ÷ sent" },
  bounced_hard: {
    label: "Hard bounces",
    formula: "Emails refused for good (the address does not exist); the address is suppressed",
  },
  bounced_soft: {
    label: "Soft bounces",
    formula: "Emails refused for now (mailbox full, server busy) after the provider gave up retrying",
  },
  bounce_rate: { label: "Bounce rate", formula: "(Hard + soft bounces) ÷ sent" },
  complained: {
    label: "Spam complaints",
    formula: "Recipients who marked the email as spam; the address is suppressed",
    caveat: "Only mailbox providers with a feedback loop report complaints",
  },
  complaint_rate: {
    label: "Complaint rate",
    formula: "Spam complaints ÷ delivered",
    caveat: "Keep it under 0.1%; above 0.3% sending is paused automatically",
  },
  unsubscribed: {
    label: "Unsubscribed",
    formula: "Contacts who unsubscribed through this campaign's links or one-click unsubscribe",
  },
  unsubscribe_rate: { label: "Unsubscribe rate", formula: "Unsubscribed ÷ delivered" },
  opened: {
    label: "Opened (estimated)",
    formula: "Recipients whose email loaded the open-tracking image at least once",
    caveat:
      "Only with open tracking on. Privacy features (such as Apple Mail's) load images without the person, and many apps block them: an estimate, not a count",
  },
  open_rate: { label: "Open rate (estimated)", formula: "Opened ÷ delivered" },
  clicked: {
    label: "Clicked",
    formula: "Recipients who clicked at least one tracked link",
    caveat: "Only with click tracking on. Clicks by link scanners are left out",
  },
  click_rate: { label: "Click rate", formula: "Clicked ÷ delivered" },
  click_to_open_rate: {
    label: "Click-to-open rate",
    formula: "Clicked ÷ opened",
    caveat: "Only meaningful with open tracking on",
  },
  clicks: { label: "Total clicks", formula: "Every click on a tracked link, including repeat clicks" },
};

export interface ReportCounts {
  accepted: number;
  delivered: number;
  bounced_soft: number;
  bounced_hard: number;
  complained: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
}

const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);

/** The rates of a report; null when the denominator is zero. */
export function reportRates(c: ReportCounts) {
  return {
    delivery_rate: ratio(c.delivered, c.accepted),
    bounce_rate: ratio(c.bounced_hard + c.bounced_soft, c.accepted),
    complaint_rate: ratio(c.complained, c.delivered),
    unsubscribe_rate: ratio(c.unsubscribed, c.delivered),
    open_rate: ratio(c.opened, c.delivered),
    click_rate: ratio(c.clicked, c.delivered),
    click_to_open_rate: ratio(c.clicked, c.opened),
  };
}

/** A CSV field (RFC 4180), with spreadsheet formula injection neutralised. */
export function csvField(v: string | number | null): string {
  if (v === null) return "";
  let s = String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
