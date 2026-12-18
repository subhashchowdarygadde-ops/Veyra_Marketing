import { Resolver } from "node:dns/promises";
import type { DnsLookup } from "../domain/domains.js";

/** DNS lookups with the system resolver; 5 s per query, two tries. */
export function nodeDns(): DnsLookup {
  const r = new Resolver({ timeout: 5000, tries: 2 });
  return {
    txt: async (name) => (await r.resolveTxt(name)).map((parts) => parts.join("")),
    mx: async (name) => r.resolveMx(name),
  };
}
