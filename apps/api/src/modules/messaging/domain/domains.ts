/**
 * Sending domains: names, the DNS records a domain needs, and how sending is limited by mode
 * (messaging module, ADR-0010). Pure functions: no I/O.
 */

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** Lower-case domain name with at least two labels, or null. IP addresses and wildcards are refused. */
export function normaliseDomain(input: string): string | null {
  const d = input.trim().toLowerCase().replace(/\.$/, "");
  if (d.length < 4 || d.length > 253) return null;
  const labels = d.split(".");
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  if (/^[0-9]+$/.test(labels[labels.length - 1]!)) return null;
  return d;
}

/**
 * Free and consumer mailbox providers (SECURITY.md §4): nobody may send bulk mail as these domains,
 * and their owners publish DMARC policies that reject it. Matched on the domain and its subdomains.
 */
const FREE_MAIL = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "ymail.com",
  "rocketmail.com",
  "aol.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "gmx.de",
  "web.de",
  "t-online.de",
  "mail.com",
  "zoho.com",
  "zohomail.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "qq.com",
  "163.com",
  "126.com",
  "sina.com",
  "naver.com",
  "daum.net",
  "rediffmail.com",
  "libero.it",
  "orange.fr",
  "free.fr",
  "laposte.net",
  "wanadoo.fr",
  "seznam.cz",
  "wp.pl",
  "o2.pl",
  "interia.pl",
  "bol.com.br",
  "uol.com.br",
  "tutanota.com",
  "fastmail.com",
  "hey.com",
]);
/** Country variants of the big providers (yahoo.co.uk, hotmail.fr, outlook.de, …). */
const FREE_MAIL_FAMILIES = /^(yahoo|hotmail|outlook|live|gmx|yandex)\.[a-z]{2,3}(\.[a-z]{2})?$/;

export function isFreeMailDomain(domain: string): boolean {
  const d = domain.toLowerCase();
  const labels = d.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const tail = labels.slice(i).join(".");
    if (FREE_MAIL.has(tail) || FREE_MAIL_FAMILIES.test(tail)) return true;
  }
  return false;
}

/**
 * Domains under the reserved `.test` top-level domain (RFC 2606) can never exist in public DNS. With
 * DNS_TEST_DOMAINS=true (development and tests only; refused in production) they count as verified
 * without a lookup, so the whole flow can be used locally.
 */
export function isTestDomain(domain: string): boolean {
  return domain.endsWith(".test");
}

export function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

export interface DnsRecord {
  /** What the record is for, shown next to it. */
  purpose: "dkim" | "mail_from_mx" | "mail_from_spf" | "dmarc";
  type: "TXT" | "MX";
  name: string;
  value: string;
  /** MX only. */
  priority?: number;
  required: boolean;
}

export interface DomainKeys {
  domain: string;
  dkim_selector: string;
  dkim_public_key: string;
  mail_from_domain: string;
}

/**
 * The records to publish. DKIM uses the domain's own key pair, so it is the same whatever the
 * provider. The return path (custom MAIL FROM) points at the email provider of the hosting region:
 * Amazon SES (ADR-0010), in the region from configuration.
 */
export function expectedRecords(d: DomainKeys, region: string): DnsRecord[] {
  return [
    {
      purpose: "dkim",
      type: "TXT",
      name: `${d.dkim_selector}._domainkey.${d.domain}`,
      value: `v=DKIM1; k=rsa; p=${d.dkim_public_key}`,
      required: true,
    },
    {
      purpose: "mail_from_mx",
      type: "MX",
      name: d.mail_from_domain,
      value: `feedback-smtp.${region}.amazonses.com`,
      priority: 10,
      required: true,
    },
    {
      purpose: "mail_from_spf",
      type: "TXT",
      name: d.mail_from_domain,
      value: "v=spf1 include:amazonses.com ~all",
      required: true,
    },
    {
      purpose: "dmarc",
      type: "TXT",
      name: `_dmarc.${d.domain}`,
      value: "v=DMARC1; p=none;",
      required: false,
    },
  ];
}

/** Lookups the check needs. Implemented with node:dns in production and faked in tests. */
export interface DnsLookup {
  txt(name: string): Promise<string[]>;
  mx(name: string): Promise<{ exchange: string; priority: number }[]>;
}

export interface CheckResult {
  dkim: boolean;
  mail_from: boolean;
  dmarc: boolean;
  /** What was found, by record name, for the settings page (at most a few values each). */
  found: Record<string, string[]>;
}

const squash = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** Compares published records with the expected ones. Lookup failures count as "not found". */
export async function checkRecords(records: DnsRecord[], dns: DnsLookup): Promise<CheckResult> {
  const found: Record<string, string[]> = {};
  const ok: Record<DnsRecord["purpose"], boolean> = {
    dkim: false,
    mail_from_mx: false,
    mail_from_spf: false,
    dmarc: false,
  };
  for (const r of records) {
    if (r.type === "MX") {
      const mx = await dns.mx(r.name).catch(() => []);
      found[`MX ${r.name}`] = mx.slice(0, 5).map((m) => `${m.priority} ${m.exchange}`);
      ok[r.purpose] = mx.some((m) => m.exchange.toLowerCase().replace(/\.$/, "") === r.value);
      continue;
    }
    const txt = await dns.txt(r.name).catch(() => []);
    found[`TXT ${r.name}`] = txt.slice(0, 5).map((t) => (t.length > 120 ? `${t.slice(0, 117)}...` : t));
    if (r.purpose === "dkim") {
      const want = squash(r.value).match(/p=([^;]+)/)?.[1];
      ok.dkim = txt.some((t) => squash(t).includes("v=dkim1") && squash(t).match(/p=([^;]+)/)?.[1] === want);
    } else if (r.purpose === "mail_from_spf") {
      // One SPF record that includes the provider (a second SPF record would make SPF fail).
      const spf = txt.filter((t) => squash(t).startsWith("v=spf1"));
      ok.mail_from_spf = spf.length === 1 && squash(spf[0]!).includes("include:amazonses.com");
    } else {
      ok.dmarc = txt.some((t) => squash(t).startsWith("v=dmarc1"));
    }
  }
  return { dkim: ok.dkim, mail_from: ok.mail_from_mx && ok.mail_from_spf, dmarc: ok.dmarc, found };
}

/** Sending modes (ADR-0010). `live` is not available until the product owner approves it. */
export type SendingMode = "capture" | "allowlist" | "live";

/** Entries are whole addresses or `@domain` for a whole domain. */
export function isAllowListed(address: string, allowlist: readonly string[]): boolean {
  const a = address.toLowerCase();
  return allowlist.some((e) => (e.startsWith("@") ? a.endsWith(e) : a === e));
}
